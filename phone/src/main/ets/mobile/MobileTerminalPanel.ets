import { runColor } from './MobileAnsi';
import type { CommandRun } from './MobileAnsi';
import { MobileSheetActions } from './MobileSheetActions';
import { PreviewKind } from 'appstate';
import type { FilePreview } from 'appstate';
import { MobileFileReader } from './MobileWorkspace';
import { FrameCallback, curves } from '@kit.ArkUI';
import { KeyCode } from '@kit.InputKit';
import { actionButtonMaterial, dialogMaterial, immersiveMaterialSupported, localizedOr, openExternalUrl } from 'platform';
import { Light, RADIUS_PILL, RADIUS_TILE, accentTint, dangerTint, neutralTint, neutralText } from './MobileTheme';
import { AgentShell, AgentTerminalSource, MobileTerminalClient, MobileTerminalShell } from './MobileTerminalClient';
import { terminalCleanup } from './MobileTerminalCleanup';
import { nativeFontList } from './MobileSettingsCopy';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

const MAX_TERMINALS: number = 8;
const TITLE_LIMIT: number = 120;
const TERMINAL_OUTPUT_PADDING: number = 14;
const TERMINAL_FIT_DEBOUNCE_MS: number = 160;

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
  agentId: string = '';
  shellPath: string = '';
  sandboxMode: string = '';
  phase: string = 'starting';
  exitCode: number | undefined = undefined;
  directory: string = '';
  transcript: string = '';
  screenVersion: number = 0;
  runs: CommandRun[] = [];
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

// Only an explicit minimize transfers live connections to the message page.
// No terminal id, output or unsubmitted command is written to disk.
export class MobileTerminalShelf {
  tabs: MobileTerminalTab[] = [];
  active: string = '';
  serial: number = 0;
  titleSerial: number = 0;
  session: string = '';
  host: string = '';
  revision: number = -1;
  // Bound by the mounted panel so returning to toolDetail can park live tabs without dismissing.
  parkForReturn?: () => boolean = undefined;

  matches(session: string, host: string, revision: number): boolean {
    return !!session && session === this.session && host === this.host && this.revision === revision;
  }

  private liveTab(id: string, session: string, host: string, revision: number): MobileTerminalTab | undefined {
    if (!id || !this.matches(session, host, revision)) return undefined;
    return this.tabs.find((item: MobileTerminalTab): boolean => item.client?.matchesTerminal(id) === true);
  }

  terminalTitle(id: string, session: string, host: string, revision: number): string {
    return this.liveTab(id, session, host, revision)?.title ?? '';
  }

  focusTerminal(id: string, session: string, host: string, revision: number): boolean {
    const tab = this.liveTab(id, session, host, revision);
    if (!tab) return false;
    this.active = tab.id;
    return true;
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
  @Link @Watch('onPageChanged') page: string;
  shelf?: MobileTerminalShelf;
  source?: AgentTerminalSource;
  @Prop targetAgentId: string = '';
  onOptionsHeight?: (height: number) => void;
  onExpanded?: (expanded: boolean) => void;
  onAgentsVisible?: (visible: boolean) => void;
  private watchToken: number = 0;
  private cancelWatch?: () => void;
  private parkHandler?: () => boolean = undefined;
  @State private agents: AgentShell[] = [];
  @State private bundle: string = '';
  @State private bundleStatus: string = '';
  @State private confirmReturn: string = '';
  @State private agentControl: string = '';
  @State private sandboxMode: string = '';
  @State private returnable: boolean = false;
  revision: number = -1;
  onQuote?: (text: string, park: () => boolean) => boolean;
  canMinimize: () => boolean = (): boolean => false;
  dismiss: () => void = (): void => {};
  @Prop @Watch('onTerminalKeyboardChanged') keyboardOpen: boolean = false;
  @Prop @Watch('onTerminalFontChanged') terminalSize: number = 13;
  @Prop @Watch('onTerminalFontChanged') terminalFamily: string = '';
  @State private tabs: MobileTerminalTab[] = [];
  @State private activeId: string = '';
  @State private editingId: string = '';
  @State private renameDraft: string = '';
  @State private renameError: string = '';
  @State private renaming: boolean = false;
  @State private phase: string = 'idle';
  @State private screenSize: string = '';
  @State private transcript: string = '';
  @State private findPage: FilePreview | undefined = undefined;
  @State private findNewer: boolean = false;
  private findTab: string = '';
  @State private runs: CommandRun[] = [];
  @State private directory: string = '';
  @State private line: string = '';
  @State private shellOptions: MobileTerminalShell[] = [];
  @State private shellMode: string = '';
  private shellToken: number = 0;
  @State private remoteKeysFor: string = '';
  private editor: TextInputController = new TextInputController();
  private multiEditor: TextAreaController = new TextAreaController();
  @State private canWrite: boolean = false;
  @State private waiting: boolean = false;
  @State private historyCount: number = 0;
  @State private browsing: boolean = false;
  private renameToken: number = 0;
  private recallToken: number = 0;
  private draftVersion: number = 0;
  private composing: boolean = false;
  private serial: number = 0;
  private titleSerial: number = 0;
  @State private followEnd: boolean = true;
  @State private newer: boolean = false;
  private movingTab: string = '';
  private readingToken: number = 0;
  private transcriptScroller: Scroller = new Scroller();
  private tabScroller: Scroller = new Scroller();
  private tabScrollToken: number = 0;
  private alive: boolean = false;
  private outputWidthPx: number = 0;
  private outputHeightPx: number = 0;
  private fitTimer: number = -1;
  private fitToken: number = 0;
  private cleanupStop?: () => void = undefined;
  private cleanupToken: number = 0;
  private cleanupHost: string = '';
  private cleanupSession: string = '';
  onCleanupVisible?: (visible: boolean) => void;
  @State @Watch('syncCleanupHeight') private cleanupPending: number = 0;
  @State @Watch('syncCleanupHeight') private cleanupBusy: boolean = false;

  private syncCleanupHeight(): void {
    if (this.alive) { this.onCleanupVisible?.(this.cleanupPending > 0 || this.cleanupBusy); }
  }

  aboutToAppear(): void {
    this.alive = true;
    terminalCleanup.open(getContext(this));
    this.bindCleanup();
    this.restoreTabs();
    this.observe(this.targetAgentId);
  }

  private restoreTabs(): void {
    const shelf = this.shelf;
    if (!shelf) { return; }
    const park = (): boolean => this.parkForReturn();
    this.parkHandler = park;
    shelf.parkForReturn = park;
    if (!shelf.tabs.length) { return; }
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
    this.onExpanded?.(restored.length > 0);
    if (!restored.length) { return; }
    const current = this.tabById(active) ?? restored[0];
    this.activeId = current.id;
    this.applyActive(current);
    this.revealTab(current.id);
  }

  private observe(target: string = ''): void {
    this.watchToken++;
    this.cancelWatch?.();
    this.cancelWatch = undefined;
    const source = this.source;
    if (!source || !this.canMinimize()) { return; }
    const token = this.watchToken;
    let requested = target;
    const initial = this.activeId;
    this.cancelWatch = source.watch(this.sessionId, (items: AgentShell[]): void => {
      if (this.watchToken === token && this.canMinimize()) {
        this.agents = items;
        if (requested) {
          const id = requested;
          requested = '';
          const match = items.find((row: AgentShell): boolean => row.id === id);
          if (match && this.alive && this.activeId === initial && !this.page && !this.editingId) {
            this.viewAgent(match);
          }
        }
        // 无本地标签时，候选模型终端会额外占一排 40 vp 和 8 vp 间距。
        this.onAgentsVisible?.(items.length > 0);
      }
    });
    if (!this.hostId) {
      source.bundle().then((state: string): void => {
        if (token === this.watchToken && this.canMinimize()) { this.bundle = state; }
      }).catch((_err: Object): void => {});
    }
  }

  private async changeBundle(): Promise<void> {
    const source = this.source;
    const token = this.watchToken;
    if (!source || this.hostId || !this.canMinimize() || this.tabs.length || this.agents.length ||
      this.bundleStatus === 'busy' || (this.bundle !== 'off' && this.bundle !== 'on')) { return; }
    const enable = this.bundle === 'off';
    this.bundleStatus = 'busy';
    let outcome = '';
    let saved = '';
    try {
      outcome = await source.bundle(enable);
      if (token !== this.watchToken || !this.canMinimize()) { return; }
      saved = await source.bundle();
    } catch (_err) { /* Stay on the last confirmed value. */ }
    if (token !== this.watchToken || !this.canMinimize()) { return; }
    if (saved) { this.bundle = saved; }
    this.bundleStatus = saved !== (enable ? 'on' : 'off') ? 'failed' :
      outcome === 'restart-required' ? 'restart' : outcome === 'applied' ? '' : 'failed';
  }

  private viewAgent(item: AgentShell): void {
    if (!this.canMinimize() || this.renaming || !this.agents.some((row: AgentShell): boolean => row.id === item.id)) { return; }
    const existing = this.tabs.find((tab: MobileTerminalTab): boolean => tab.agentId === item.id);
    if (existing) { this.selectTab(existing.id); return; }
    if (this.tabs.length >= MAX_TERMINALS) { return; }
    this.hideShells();
    this.clearRenameState();
    const tab = new MobileTerminalTab('terminal-' + (++this.serial),
      item.title || localizedOr(getContext(this), $r('app.string.mobile_terminal_agent'), 'Agent'));
    tab.agentId = item.id;
    this.tabs = this.tabs.concat([tab]);
    this.onExpanded?.(true);
    this.activeId = tab.id;
    this.attachClient(tab);
    this.applyActive(tab);
    this.openClient(tab);
    this.revealTab(tab.id);
  }

  private async returnToAgent(confirmed: boolean): Promise<void> {
    const tab = this.activeTab();
    if (this.findOpen() || !tab?.agentId || !tab.client || !this.canMinimize() || this.waiting ||
      !this.returnable || (confirmed && this.confirmReturn !== tab.id)) { return; }
    const client = tab.client;
    this.confirmReturn = '';
    const outcome = await client.handBack(confirmed);
    if (!this.canMinimize() || this.activeTab() !== tab || tab.client !== client) { return; }
    if (outcome === 'needs-confirmation' && client.canReturn) { this.confirmReturn = tab.id; }
    else if (outcome !== 'returned') {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_terminal_return_failed') });
    }
  }

  private quoteOutput(tab: MobileTerminalTab, text: string, fromFind: boolean): void {
    if (!this.alive || !this.onQuote || !this.canMinimize() || tab !== this.activeTab() ||
      this.editingId || this.renaming || this.confirmReturn || this.shellMode || this.optionsOpen() ||
      this.findOpen() !== fromFind || !text.trim()) return;
    if (text.length > 32000) {
      this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_terminal_quote_limit') });
      return;
    }
    const accepted = this.onQuote(text, (): boolean => {
      if (fromFind) this.closeFind();
      return this.park();
    });
    if (accepted) this.dismiss();
    else this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_terminal_quote_failed') });
  }

  private quoteMatches(page: FilePreview, text: string): void {
    const tab = this.activeTab();
    if (tab && tab.id === this.findTab && (tab.screenVersion ?? 0) === (tab.client?.screenVersion ?? 0) &&
      this.findPage?.text === page.text) {
      this.quoteOutput(tab, text, true);
    }
  }

  private confirmOutputLink(run: CommandRun): void {
    const owner = this.activeTab();
    const url = run.href;
    if (!url || !owner || !this.alive || !this.runs.includes(run)) { return; }
    this.getUIContext().showAlertDialog({
      title: $r('app.string.chat_link_open_title'),
      message: url,
      systemMaterial: dialogMaterial(),
      autoCancel: true,
      buttons: [
        { value: $r('app.string.chat_link_open_cancel'), action: (): void => {} },
        { value: $r('app.string.chat_link_open_browser'), action: (): void => {
          if (this.alive && owner === this.activeTab() && this.runs.includes(run)) {
            openExternalUrl(url).catch((_err: Object): void => {});
          }
        } }
      ]
    });
  }

  private outputMenu(): EditMenuOptions {
    const id = TextMenuItemId.of('dshm.terminal.quote');
    let owner: MobileTerminalTab | undefined = undefined;
    let snapshot = '';
    let version = 0;
    const prepare = (items: TextMenuItem[]): TextMenuItem[] => {
      const menu = items.filter((item: TextMenuItem): boolean => !item.id.equals(id));
      const copy = menu.findIndex((item: TextMenuItem): boolean => item.id.equals(TextMenuItemId.COPY));
      if (copy >= 0 && owner && this.onQuote && this.canMinimize() && owner === this.activeTab()) {
        const quote: TextMenuItem = { id: id, content: $r('app.string.chat_quote') };
        menu.splice(copy + 1, 0, quote);
      }
      return menu;
    };
    const options: EditMenuOptions = {
      onCreateMenu: (items: TextMenuItem[]): TextMenuItem[] => {
        owner = this.activeTab();
        version = owner?.screenVersion ?? 0;
        snapshot = this.transcript;
        return prepare(items);
      },
      onPrepareMenu: prepare,
      onMenuItemClick: (item: TextMenuItem, range: TextRange): boolean => {
        if (!item.id.equals(id)) return false;
        const tab = owner;
        owner = undefined;
        if (!tab || tab !== this.activeTab() || !this.alive) return true;
        const first = range.start ?? -1;
        const last = range.end ?? -1;
        const start = Math.min(first, last);
        const end = Math.max(first, last);
        if (start < 0 || start >= end || end > snapshot.length ||
          !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return true;
        const selected = snapshot.slice(start, end);
        if (version !== (tab.screenVersion ?? 0) || version !== (tab.client?.screenVersion ?? 0) ||
          selected !== this.transcript.slice(start, end) ||
          /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(selected)) {
          this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_terminal_quote_changed') });
          return true;
        }
        this.quoteOutput(tab, selected, false);
        return true;
      }
    };
    return options;
  }

  private minimize(): void {
    if (this.park()) { this.dismiss(); }
  }

  private bindCleanup(): void {
    this.cleanupToken++;
    this.cleanupStop?.();
    this.cleanupStop = undefined;
    this.cleanupBusy = false;
    this.cleanupHost = this.hostId;
    this.cleanupSession = this.sessionId;
    const token: number = this.cleanupToken;
    this.cleanupPending = terminalCleanup.count(this.cleanupHost, this.cleanupSession);
    this.cleanupStop = terminalCleanup.subscribe((): void => {
      if (token !== this.cleanupToken || !this.alive) return;
      this.cleanupPending = terminalCleanup.count(this.cleanupHost, this.cleanupSession);
    });
  }

  private unbindCleanup(): void {
    this.cleanupToken++;
    this.cleanupStop?.();
    this.cleanupStop = undefined;
    this.cleanupBusy = false;
    this.cleanupPending = 0;
    this.cleanupHost = '';
    this.cleanupSession = '';
  }

  private cleanupBlocked(): boolean {
    for (let i: number = 0; i < this.tabs.length; i++) {
      const tab: MobileTerminalTab = this.tabs[i];
      if (tab.agentId) continue;
      if (tab.phase === 'starting' || tab.phase === 'stopping' || tab.phase === 'closeFailed') {
        return true;
      }
    }
    return false;
  }

  private retryCleanup(): void {
    if (!this.alive || this.cleanupBusy || this.sessionId.length === 0) return;
    const host: string = this.cleanupHost;
    const session: string = this.cleanupSession;
    if (host !== this.hostId || session !== this.sessionId) return;
    if (this.cleanupBlocked()) return;
    if (terminalCleanup.count(host, session) === 0) return;
    const token: number = this.cleanupToken;
    this.cleanupBusy = true;
    MobileTerminalClient.retryClosures(this.hostId, this.sessionId).then((): void => {
      this.finishCleanup(token);
    }).catch((_err: Object): void => {
      this.finishCleanup(token);
    });
  }

  private finishCleanup(token: number): void {
    if (token !== this.cleanupToken || !this.alive) return;
    this.cleanupBusy = false;
    this.cleanupPending = terminalCleanup.count(this.cleanupHost, this.cleanupSession);
  }

  private optionsOpen(): boolean {
    return this.page === 'terminalOptions';
  }

  private openOptions(): void {
    if (this.renaming) return;
    this.page = 'terminalOptions';
  }

  private leaveOptions(): void {
    if (!this.optionsOpen()) return;
    if (this.editingId.length > 0) { this.cancelRename(); }
    this.page = '';
  }

  private findOpen(): boolean {
    return this.page === 'terminalFind' && this.findPage !== undefined;
  }

  private openFind(): void {
    if (this.renaming || this.editingId.length > 0 || this.transcript.length === 0) return;
    const text: string = this.transcript;
    this.cancelFit();
    if (this.alive) { this.getUIContext().getFocusController().clearFocus(); }
    const page: FilePreview = {
      path: 'terminal.txt', name: 'terminal.txt', kind: PreviewKind.TEXT, text: text,
      language: '', size: text.length, truncated: false, note: ''
    };
    this.findTab = this.activeId;
    this.findNewer = this.newer;
    this.findPage = page;
    this.page = 'terminalFind';
  }

  // 只在读者明确要求时替换查找页，保持正在阅读的终端缓冲与命令草稿不变。
  private refreshFind(): void {
    if (!this.alive || !this.findOpen() || !this.findTab || this.activeId !== this.findTab) { return; }
    const tab = this.activeTab();
    if (!tab || tab.id !== this.findTab || !tab.client) { return; }
    const text = tab.client.transcript();
    this.findNewer = false;
    if (this.findPage?.text === text) { return; }
    this.findPage = {
      path: 'terminal.txt', name: 'terminal.txt', kind: PreviewKind.TEXT, text: text,
      language: '', size: text.length, truncated: false, note: ''
    };
  }

  private closeFind(): void {
    if (this.page === 'terminalFind') this.page = '';
    if (this.findPage === undefined) return;
    if (this.alive) { this.getUIContext().getFocusController().clearFocus(); }
    this.findTab = '';
    this.findNewer = false;
    this.findPage = undefined;
    if (this.alive) { this.scheduleFit(); }
  }

  private findSource(): FilePreview {
    const page: FilePreview | undefined = this.findPage;
    return page === undefined ? {
      path: 'terminal.txt', name: 'terminal.txt', kind: PreviewKind.TEXT, text: '', language: '',
      size: 0, truncated: false, note: ''
    } : page;
  }

  private onPageChanged(): void {
    if (this.page === 'terminalFind') return;
    if (this.findPage !== undefined) {
      if (this.alive) { this.getUIContext().getFocusController().clearFocus(); }
      this.findTab = '';
      this.findNewer = false;
      this.findPage = undefined;
      if (this.alive) { this.scheduleFit(); }
    }
    if (this.optionsOpen()) return;
    if (this.editingId.length > 0) { this.cancelRename(); }
    this.hideShells();
  }

  // Return-to-source parking: hand the live tabs to the shelf without dismissing the panel.
  private parkForReturn(): boolean {
    if (this.editingId) { this.cancelRename(); return false; }
    if (this.confirmReturn) { this.confirmReturn = ''; return false; }
    if (this.shellMode) { this.hideShells(); return false; }
    if (this.findPage !== undefined || this.page === 'terminalFind') { this.closeFind(); return false; }
    if (!this.tabs.length) { return true; }
    return this.park();
  }

  private park(): boolean {
    const shelf = this.shelf;
    if (!shelf || shelf.tabs.length || !this.tabs.length || this.renaming ||
      this.editingId.length || this.findPage !== undefined || !this.canMinimize()) { return false; }
    this.cancelFit();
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
    return true;
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.unbindCleanup();
    this.cancelFit();
    const shelf = this.shelf;
    if (shelf && this.parkHandler !== undefined && shelf.parkForReturn === this.parkHandler) {
      shelf.parkForReturn = undefined;
    }
    this.parkHandler = undefined;
    this.release();
  }

  // Release manual shells and detach from agent-owned processes without killing them.
  private release(): void {
    this.cancelFit();
    this.watchToken++;
    this.cancelWatch?.();
    this.cancelWatch = undefined;
    this.agents = [];
    this.bundle = '';
    this.bundleStatus = '';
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
    if (this.findPage !== undefined || this.page === 'terminalFind') { this.closeFind(); }
    this.confirmReturn = '';
    this.returnable = false;
    this.agentControl = '';
    this.sandboxMode = '';
    this.movingTab = '';
    this.readingToken++;
    this.recallToken++;
    this.composing = false;
    this.newer = false;
    this.phase = 'idle';
    this.transcript = '';
    this.runs = [];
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
    if (this.alive) {
      this.bindCleanup();
      this.observe();
    }
    this.titleSerial = 0;
    this.line = '';
    this.directory = '';
    this.transcript = '';
    this.runs = [];
    this.phase = 'idle';
    this.canWrite = false;
    this.sandboxMode = '';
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
    this.recallToken++;
    this.composing = false;
    tab.phase = 'starting';
    tab.screenVersion = 0;
    tab.exitCode = undefined;
    tab.directory = '';
    tab.transcript = '';
    tab.runs = [];
    tab.line = '';
    tab.submitted = '';
    tab.canWrite = false;
    tab.sandboxMode = '';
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
    tab.client = new MobileTerminalClient(this.sessionId, this.hostId, (): void => { tab.notify?.(); }, tab.agentId);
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
    tab.exitCode = current.exitCode;
    tab.directory = current.directory;
    // A paused reader and an open search belong to one screen only.
    if (tab.screenVersion !== current.screenVersion) {
      tab.screenVersion = current.screenVersion;
      if (this.findPage && this.findTab === tab.id && this.activeId === tab.id) this.closeFind();
      tab.followEnd = true;
      tab.readingY = 0;
    }
    // Hold a bounded snapshot while reading. The client's live tail can wrap independently.
    const latest = current.transcript();
    if (this.findPage && this.findTab === tab.id && tab.id === this.activeId) {
      this.findNewer = latest !== this.findPage.text;
    }
    if (tab.followEnd) {
      tab.transcript = latest;
      tab.runs = current.transcriptRuns();
    }
    tab.newer = !tab.followEnd && latest !== tab.transcript;
    tab.canWrite = current.writable;
    tab.sandboxMode = current.sandboxMode;
    tab.waiting = current.pending || !!current.returning;
    tab.historyCount = current.historyCount();
    tab.browsing = current.browsingHistory();
    if (current.acknowledged !== tab.lastAck) {
      tab.lastAck = current.acknowledged;
      if (tab.line === tab.submitted) tab.line = '';
      tab.submitted = '';
    }
  }

  private applyActive(tab: MobileTerminalTab): void {
    this.agentControl = tab.client?.control ?? '';
    this.sandboxMode = tab.sandboxMode;
    this.returnable = !!tab.agentId && tab.canWrite && tab.client?.canReturn === true;
    if (this.confirmReturn !== tab.id || !this.returnable) { this.confirmReturn = ''; }
    if (this.remoteKeysFor !== tab.id) { this.remoteKeysFor = ''; }
    this.phase = tab.phase;
    this.screenSize = tab.client?.screenSize ?? '';
    this.directory = tab.directory;
    this.transcript = tab.transcript;
    this.runs = tab.runs;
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
    if (this.findPage !== undefined || this.page === 'terminalFind') { this.closeFind(); }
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
      this.onExpanded?.(false);
      return;
    }
    let next: number = index;
    if (next >= remaining.length) next = remaining.length - 1;
    const target: MobileTerminalTab = remaining[next];
    this.recallToken++;
    this.composing = false;
    this.activeId = target.id;
    this.syncTab(target);
    this.applyActive(target);
    this.tabs = remaining.slice();
    this.scheduleFit();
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
    this.onExpanded?.(true);
    this.activeId = tab.id;
    this.attachClient(tab);
    this.applyMeasuredToTab(tab);
    this.syncTab(tab);
    this.applyActive(tab);
    this.tabs = this.tabs.slice();
    this.openClient(tab);
    this.revealTab(tab.id);
  }

  private reconnectAction(tab: MobileTerminalTab | undefined): () => void {
    const client = tab?.client;
    return (): void => {
      if (!tab || !client || tab.phase === 'exited' || tab !== this.activeTab() || tab.client !== client ||
        this.renaming || this.editingId || this.waiting || this.confirmReturn) { return; }
      client.reconnect();
    };
  }

  private restartActive(tab: MobileTerminalTab): void {
    const previous: MobileTerminalClient | undefined = tab.client;
    tab.client = undefined;
    previous?.stop().catch((_err: Object): void => {});
    this.resetTab(tab);
    this.attachClient(tab);
    this.applyMeasuredToTab(tab);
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
    if (this.findPage !== undefined || this.page === 'terminalFind') { this.closeFind(); }
    if (this.editingId.length > 0) this.clearRenameState();
    this.recallToken++;
    this.composing = false;
    this.activeId = id;
    this.syncTab(target);
    this.applyActive(target);
    this.tabs = this.tabs.slice();
    this.scheduleFit();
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

  // Resizing a remote PTY for the IME forces a full ConPTY repaint and changes
  // absolute cursor coordinates. Only the ArkUI scroll window should shrink.
  private onTerminalKeyboardChanged(): void {
    if (!this.hostId) return;
    if (this.keyboardOpen) { this.cancelFit(); }
    else { this.scheduleFit(); }
  }

  private onTerminalFontChanged(): void {
    this.scheduleFit();
  }

  private cancelFit(): void {
    this.fitToken++;
    if (this.fitTimer !== -1) {
      clearTimeout(this.fitTimer);
      this.fitTimer = -1;
    }
  }

  private scheduleFit(): void {
    if (!this.alive || this.findOpen()) return;
    this.cancelFit();
    if (this.hostId && this.keyboardOpen) return;
    const token: number = this.fitToken;
    this.fitTimer = setTimeout((): void => {
      if (token !== this.fitToken || !this.alive) return;
      this.fitTimer = -1;
      this.applyMeasuredToTab(this.activeTab());
    }, TERMINAL_FIT_DEBOUNCE_MS);
  }

  private recordOutputArea(area: Area): void {
    const context = this.getUIContext();
    const inset = 2 * TERMINAL_OUTPUT_PADDING + 1;
    this.outputWidthPx = context.vp2px(Number(area.width) - inset);
    this.outputHeightPx = context.vp2px(Number(area.height) - inset);
    this.scheduleFit();
  }

  private applyMeasuredToTab(tab: MobileTerminalTab | undefined): void {
    if (!this.alive || this.findOpen() || (this.hostId && this.keyboardOpen) ||
      !tab?.client || tab.agentId || tab !== this.activeTab() ||
      !(this.outputWidthPx > 0 && this.outputHeightPx > 0)) { return; }
    const context = this.getUIContext();
    const glyphWidth = context.getMeasureUtils().measureText({
      textContent: '0000000000000000', fontSize: this.terminalTextSize(), fontFamily: this.terminalTextFamily()
    }) / 16;
    const lineHeight = context.fp2px(this.terminalLineHeight());
    if (glyphWidth > 0 && lineHeight > 0) {
      tab.client.fitViewport(Math.floor(this.outputWidthPx / glyphWidth), Math.floor(this.outputHeightPx / lineHeight));
    }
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
    if (this.findOpen()) return;
    const tab: MobileTerminalTab | undefined = this.tabById(tabId);
    if (tab === undefined) return;
    if (value !== this.line) { this.draftVersion++; }
    this.line = value;
    tab.line = value;
  }

  private setActiveLine(value: string): void {
    this.line = value;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab !== undefined) tab.line = value;
  }

  private recallPrevious(tabId?: string): void {
    if (tabId !== undefined && tabId !== this.activeId) return;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    const current: MobileTerminalClient | undefined = tab?.client;
    if (tab === undefined || current === undefined) return;
    const recalled: string | undefined = current.historyUp(this.line);
    if (recalled !== undefined) {
      this.setActiveLine(recalled);
      this.composing = false;
      if (this.localManual(tab.id)) this.scheduleRecallCaret(tab.id, recalled);
    }
    this.browsing = current.browsingHistory();
    tab.browsing = this.browsing;
  }

  private recallNext(tabId?: string): void {
    if (tabId !== undefined && tabId !== this.activeId) return;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    const current: MobileTerminalClient | undefined = tab?.client;
    if (tab === undefined || current === undefined) return;
    const recalled: string | undefined = current.historyDown();
    if (recalled !== undefined) {
      this.setActiveLine(recalled);
      this.composing = false;
      if (this.localManual(tab.id)) this.scheduleRecallCaret(tab.id, recalled);
    }
    this.browsing = current.browsingHistory();
    tab.browsing = this.browsing;
  }

  private historyKeysVisible(tabId: string): boolean {
    return this.localManual(tabId) && (this.historyCount > 0 || this.browsing);
  }

  private canRecallPrevious(tabId: string): boolean {
    return this.localManual(tabId) && this.canWrite && !this.waiting && this.historyCount > 0;
  }

  private canRecallNext(tabId: string): boolean {
    return this.localManual(tabId) && this.canWrite && !this.waiting && this.browsing;
  }

  private scheduleRecallCaret(tabId: string, value: string): void {
    const token: number = ++this.recallToken;
    const version: number = this.draftVersion;
    this.getUIContext().postFrameCallback(new TerminalTabScrollFrame((): void => {
      if (token !== this.recallToken || version !== this.draftVersion || this.activeId !== tabId ||
        !this.localManual(tabId) || this.line !== value || this.findOpen() || !this.canWrite || this.waiting) return;
      this.multiEditor.caretPosition(value.length);
    }));
  }

  private onDraftChanged(tabId: string, value: string, previewText?: PreviewText): void {
    if (this.localManual(tabId)) {
      this.composing = previewText !== undefined && previewText.value.length > 0;
    }
    this.setDraft(tabId, value);
  }

  private draftKeyHasModifier(event: KeyEvent): boolean {
    if (event.metaKey > 0) return true;
    if (event.getModifierKeyState === undefined) return false;
    return event.getModifierKeyState(['Shift']) || event.getModifierKeyState(['Alt']) ||
      event.getModifierKeyState(['Ctrl']);
  }

  private physicalKeyName(event: KeyEvent): string {
    const code: number = event.keyCode;
    if (code === KeyCode.KEYCODE_ESCAPE) return 'Esc';
    if (code === KeyCode.KEYCODE_TAB) return this.draftKeyHasModifier(event) ? 'Shift+Tab' : 'Tab';
    if (code === KeyCode.KEYCODE_DPAD_UP) return '↑';
    if (code === KeyCode.KEYCODE_DPAD_DOWN) return '↓';
    if (code === KeyCode.KEYCODE_DPAD_LEFT) return '←';
    if (code === KeyCode.KEYCODE_DPAD_RIGHT) return '→';
    if (code === KeyCode.KEYCODE_MOVE_HOME) return 'Home';
    if (code === KeyCode.KEYCODE_MOVE_END) return 'End';
    if (code === KeyCode.KEYCODE_PAGE_UP) return 'PgUp';
    if (code === KeyCode.KEYCODE_PAGE_DOWN) return 'PgDn';
    if (code === KeyCode.KEYCODE_FORWARD_DEL || code === KeyCode.KEYCODE_DEL) return 'Del';
    if (code === KeyCode.KEYCODE_ENTER || code === KeyCode.KEYCODE_NUMPAD_ENTER) return 'Enter';
    return '';
  }

  private handleDraftKey(tabId: string, event: KeyEvent): boolean {
    if (event.type !== KeyType.Down) return false;
    if (this.hostId.length > 0) {
      // Remote terminal: physical navigation/control keys go straight to xterm input when the key pad is active.
      if (this.remoteKeysFor !== tabId || this.findOpen() || this.editingId || !this.canWrite || this.waiting ||
        this.composing) return false;
      const key: string = this.physicalKeyName(event);
      if (key.length === 0) return false;
      this.terminalKey(tabId, key);
      return true;
    }
    if (event.keyCode !== KeyCode.KEYCODE_DPAD_UP && event.keyCode !== KeyCode.KEYCODE_DPAD_DOWN) return false;
    if (!this.localManual(tabId) || this.findOpen() || this.editingId || !this.canWrite || this.waiting) return false;
    if (this.composing || this.draftMultiline() || this.draftKeyHasModifier(event)) return false;
    if (event.keyCode === KeyCode.KEYCODE_DPAD_UP) {
      if (this.historyCount <= 0) return false;
      this.recallPrevious(tabId);
      return true;
    }
    if (event.keyCode === KeyCode.KEYCODE_DPAD_DOWN) {
      if (!this.browsing) return false;
      this.recallNext(tabId);
      return true;
    }
    return false;
  }

  private clearDisplay(): void {
    const current: MobileTerminalClient | undefined = this.activeClient();
    if (current === undefined) return;
    const tab = this.activeTab();
    if (tab) { tab.followEnd = true; tab.readingY = 0; }
    current.clearScreen();
  }

  private moveDraft(tabId: string, key: string): void {
    if (this.findOpen() || this.activeId !== tabId || !this.canWrite || this.waiting || this.editingId || !this.line) return;
    if (key === 'clear') {
      this.setDraft(tabId, '');
      return;
    }
    const length = this.line.length;
    const local = this.localManual(tabId);
    const offset: number = local ? this.multiEditor.getCaretOffset().index : this.editor.getCaretOffset().index;
    const caret = Math.max(0, Math.min(length, offset));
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
    if (local) this.multiEditor.caretPosition(next);
    else this.editor.caretPosition(next);
  }

  private localManual(tabId: string): boolean {
    if (this.hostId.length > 0) return false;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    return tab !== undefined && tab.id === tabId && !tab.agentId;
  }

  private draftMultiline(): boolean {
    return this.line.indexOf('\n') >= 0 || this.line.indexOf('\r') >= 0;
  }

  private lineCount(): number {
    const text: string = this.line.split('\r\n').join('\n').split('\r').join('\n');
    return text.split('\n').length;
  }

  private insertNewline(tabId: string): void {
    if (this.findOpen() || this.activeId !== tabId || !this.canWrite || this.waiting || this.editingId) return;
    if (!this.localManual(tabId)) return;
    const length: number = this.line.length;
    let caret: number = Math.max(0, Math.min(length, this.multiEditor.getCaretOffset().index));
    // ArkUI indexes UTF-16 units. Do not split a surrogate pair when inserting a manual newline.
    if (caret > 0 && caret < length && this.line.charCodeAt(caret) >= 0xdc00 &&
      this.line.charCodeAt(caret) <= 0xdfff && this.line.charCodeAt(caret - 1) >= 0xd800 &&
      this.line.charCodeAt(caret - 1) <= 0xdbff) {
      caret += 1;
    }
    this.setDraft(tabId, this.line.slice(0, caret) + '\n' + this.line.slice(caret));
    this.multiEditor.caretPosition(caret + 1);
  }

  private terminalKey(tabId: string, key: string): void {
    const tab = this.activeTab();
    const current = tab?.client;
    if (this.findOpen() || !tab || !current || tab.id !== tabId || !this.hostId || this.remoteKeysFor !== tabId ||
      this.editingId || !current.writable || current.pending) return;
    // ACK for a key must not consume a line from a rejected command or a later edit.
    tab.submitted = '';
    if (!tab.followEnd) this.resumeOutput();
    current.sendKey(key).catch((_err: Object): void => {
      current.stop('uncertain').catch((_stopError: Object): void => {});
    });
  }

  private interruptLocal(tabId: string): void {
    const tab = this.activeTab();
    const current = tab?.client;
    if (this.findOpen() || !tab || !current || tab.id !== tabId || !this.localManual(tabId) ||
      this.editingId || !current.writable || current.pending) return;
    // Ctrl+C abandons the draft line and forwards the raw tty interrupt byte to the running command.
    tab.submitted = '';
    if (!tab.followEnd) this.resumeOutput();
    this.setDraft(tabId, '');
    current.sendKey('Ctrl+C').catch((_err: Object): void => {
      current.stop('uncertain').catch((_stopError: Object): void => {});
    });
  }

  private deliver(tabId: string, script: boolean): void {
    if (this.findOpen() || !this.canWrite || this.waiting || !this.line.trim()) return;
    if (this.activeId !== tabId) return;
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (tab === undefined || tab.id !== tabId) return;
    const current: MobileTerminalClient | undefined = tab.client;
    if (current === undefined) return;
    const line = this.line;
    const confirm = current.needsResendConfirmation(line);
    const draft = this.draftVersion;
    const version = current.screenVersion;
    let consumed = false;
    const send = (): void => {
      if (consumed || (confirm && (!this.alive || draft !== this.draftVersion)) || this.activeTab() !== tab || tab.client !== current ||
        current.screenVersion !== version || this.line !== line || !current.writable ||
        current.pending || current.returning || this.findOpen() || this.editingId) { return; }
      consumed = true;
      tab.submitted = this.line;
      if (!tab.followEnd) { this.resumeOutput(); }
      const failed = (_err: Object): void => {
        current.stop('uncertain').catch((_stopError: Object): void => {});
      };
      if (script) { current.sendScript(this.line).catch(failed); }
      else { current.send(this.line).catch(failed); }
    };
    if (!confirm) { send(); return; }
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_terminal_resend_title'),
      message: $r('app.string.mobile_terminal_uncertain'),
      systemMaterial: dialogMaterial(),
      autoCancel: true,
      buttons: [
        { value: $r('app.string.mobile_terminal_rename_cancel'), action: (): void => {} },
        { value: $r('app.string.mobile_terminal_resend'), action: send }
      ]
    });
  }

  private submit(tabId: string): void {
    // Multi-line local drafts never submit from Enter; only the run button uses sendScript.
    if (this.localManual(tabId) && this.draftMultiline()) return;
    this.deliver(tabId, false);
  }

  private runAction(tabId: string): void {
    this.deliver(tabId, this.localManual(tabId) && this.draftMultiline());
  }

  private runLabel(tabId: string): Resource {
    if (this.activeId === tabId && this.activeTab()?.client?.needsResendConfirmation(this.line)) {
      return $r('app.string.mobile_terminal_resend');
    }
    if (this.localManual(tabId) && this.draftMultiline()) {
      return $r('app.string.mobile_terminal_run_lines', this.lineCount().toString());
    }
    return $r('app.string.mobile_terminal_run');
  }

  private renameAvailable(): boolean {
    const tab = this.activeTab();
    return !!tab && !this.renaming && (!tab.agentId || this.phase === 'ready' || this.phase === 'readonly');
  }

  private startRename(): void {
    const tab: MobileTerminalTab | undefined = this.activeTab();
    if (!tab || !this.renameAvailable()) return;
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
    if (tab.phase === 'unconfirmed' || tab.phase === 'disconnected') { return Light.WARNING; }
    if (tab.phase === 'closeFailed' || tab.phase === 'failed' || tab.phase === 'uncertain') {
      return Light.DANGER;
    }
    return Light.TEXT_TERTIARY;
  }

  private statusLabel(): Resource {
    if (this.phase === 'ready' && !this.waiting && this.agentControl) {
      return this.agentControl === 'agent' ? $r('app.string.mobile_terminal_agent_active') :
        $r('app.string.mobile_terminal_user_active');
    }
    if (this.phase === 'idle') return $r('app.string.mobile_terminal_idle');
    if (this.phase === 'starting') return $r('app.string.mobile_terminal_starting');
    if (this.phase === 'stopping') return $r('app.string.mobile_terminal_stopping');
    if (this.phase === 'exited') {
      const exitCode: number | undefined = this.activeTab()?.exitCode;
      return $r('app.string.mobile_terminal_exited', exitCode === undefined ? '—' : exitCode.toString());
    }
    if (this.phase === 'closed') return $r('app.string.mobile_terminal_closed');
    if (this.phase === 'disconnected') return $r('app.string.mobile_terminal_disconnected');
    if (this.phase === 'unconfirmed') return $r('app.string.mobile_terminal_uncertain');
    if (this.phase === 'uncertain') return $r('app.string.mobile_terminal_uncertain');
    if (this.phase === 'closeFailed') return $r('app.string.mobile_terminal_close_failed');
    if (this.phase === 'invalid') return $r('app.string.mobile_terminal_invalid');
    if (this.phase === 'failed') return $r('app.string.mobile_terminal_failed');
    if (this.phase === 'readonly') return $r('app.string.mobile_terminal_readonly');
    if (!this.waiting && this.screenSize) { return $r('app.string.mobile_terminal_grid', this.screenSize); }
    return this.waiting ? $r('app.string.mobile_terminal_waiting') : $r('app.string.mobile_terminal_ready');
  }

  private sandboxKnown(mode: string): boolean {
    return mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access';
  }

  private sandboxLabel(mode: string): Resource {
    if (mode === 'read-only') return $r('app.string.mobile_terminal_sandbox_read_only');
    if (mode === 'workspace-write') return $r('app.string.mobile_terminal_sandbox_workspace_write');
    return $r('app.string.mobile_terminal_sandbox_full_access');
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
            ForEach(['Ctrl+C', 'Ctrl+D', 'Ctrl+Z', 'Ctrl+L', 'Esc', 'Tab', 'Shift+Tab', '↑', '↓', '←', '→',
              'Home', 'End', 'PgUp', 'PgDn', '⌫', 'Del', 'Enter'], (key: string) => {
              Button(key).height(32).constraintSize({ minWidth: 38 }).fontSize(14)
                .fontColor(Light.TEXT).backgroundColor(Light.PRESS_BG).padding({ left: 9, right: 9 })
                .focusOnTouch(false).enabled(!this.waiting)
                .accessibilityText($r('app.string.mobile_terminal_key_send', key))
                .onClick((): void => { this.terminalKey(tabId, key); })
            }, (key: string): string => key)
          }
        }.layoutWeight(1).height(32).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      } else {
        Scroll() {
          Row({ space: 5 }) {
            if (this.historyKeysVisible(tabId)) {
              Button('↑')
                .height(32).constraintSize({ minWidth: 38 }).padding({ left: 9, right: 9 }).fontSize(17)
                .fontColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
                .focusOnTouch(false).enabled(this.canRecallPrevious(tabId))
                .opacity(this.canRecallPrevious(tabId) ? 1 : 0.4)
                .accessibilityText($r('app.string.mobile_terminal_prev_accessibility'))
                .onClick((): void => { this.recallPrevious(tabId); })
              Button('↓')
                .height(32).constraintSize({ minWidth: 38 }).padding({ left: 9, right: 9 }).fontSize(17)
                .fontColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
                .focusOnTouch(false).enabled(this.canRecallNext(tabId))
                .opacity(this.canRecallNext(tabId) ? 1 : 0.4)
                .accessibilityText($r('app.string.mobile_terminal_next_accessibility'))
                .onClick((): void => { this.recallNext(tabId); })
            }
            ForEach(['Home', '←', '→', 'End', 'clear'], (key: string) => {
              Button(key === 'clear' ? $r('app.string.mobile_terminal_clear_input') : key)
                .height(32).constraintSize({ minWidth: key === 'clear' ? 52 : 38 }).padding({ left: 9, right: 9 })
                .fontSize(key === '←' || key === '→' ? 17 : 13)
                .fontColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
                .focusOnTouch(false).enabled(this.line.length > 0 && !this.waiting)
                .onClick((): void => { this.moveDraft(tabId, key); })
            }, (key: string): string => key)
            if (this.localManual(tabId)) {
              Button('Ctrl+C')
                .height(32).constraintSize({ minWidth: 52 }).padding({ left: 9, right: 9 }).fontSize(13)
                .fontColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
                .focusOnTouch(false).enabled(this.canWrite && !this.waiting)
                .accessibilityText($r('app.string.mobile_terminal_key_send', 'Ctrl+C'))
                .onClick((): void => { this.interruptLocal(tabId); })
              Button($r('app.string.mobile_terminal_newline'))
                .height(32).constraintSize({ minWidth: 38 }).padding({ left: 9, right: 9 }).fontSize(13)
                .fontColor(Light.TEXT_SECONDARY).backgroundColor(Light.PRESS_BG)
                .focusOnTouch(false).enabled(this.line.length > 0 && !this.waiting)
                .accessibilityText($r('app.string.mobile_terminal_newline_accessibility'))
                .onClick((): void => { this.insertNewline(tabId); })
            }
          }
        }.layoutWeight(1).height(32).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
      }
    }.width('100%').height(32)
  }

  @Builder
  TerminalComposer(tabId: string) {
    if (this.canWrite && !this.editingId && ((this.hostId || this.line.length || this.historyKeysVisible(tabId)) ||
      this.localManual(tabId))) {
      this.TerminalKeys(tabId)
    }
    Row({ space: 8 }) {
      if (this.localManual(tabId)) {
        TextArea({
          text: this.line, controller: this.multiEditor,
          placeholder: $r('app.string.mobile_terminal_multiline_placeholder')
        })
          .constraintSize({ minHeight: 44 })
          .maxLines(4)
          .layoutWeight(1)
          .borderRadius(RADIUS_TILE)
          .fontFamily(this.terminalTextFamily())
          .fontSize(this.terminalTextSize())
          .fontColor(Light.TEXT)
          .backgroundColor(Light.SURFACE_ALT)
          .padding({ left: 12, right: 12, top: 8, bottom: 8 })
          .enabled(this.canWrite && !this.waiting)
          .enterKeyType(this.draftMultiline() ? EnterKeyType.NEW_LINE : EnterKeyType.Send)
          .onChange((value: string, previewText?: PreviewText): void => {
            this.onDraftChanged(tabId, value, previewText);
          })
          .onKeyPreIme((event: KeyEvent): boolean => this.handleDraftKey(tabId, event))
          .onSubmit((): void => { this.submit(tabId); })
      } else {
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
          .onSubmit((): void => { this.submit(tabId); })
      }
      Row() {
        MobileSheetActions({ actionHeight: 44 }) {
          Button() {
            Text(this.runLabel(tabId))
              .fontSize(15).maxLines(1).minFontSize(11).maxFontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .width('100%').padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .focusOnTouch(false)
          .enabled(this.canWrite && !this.waiting && this.line.trim().length > 0)
          .onClick((): void => { this.runAction(tabId); })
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
              .onClick((): void => { this.launchShell(shell); this.page = ''; })
          }, (shell: MobileTerminalShell): string => shell.path)
        }
      }.scrollable(ScrollDirection.Horizontal).width('100%').align(Alignment.Start).scrollBar(BarState.Off)
    } else if (this.shellMode) {
      Text(this.shellMode === 'loading' ? $r('app.string.mobile_terminal_shell_loading') :
        $r('app.string.mobile_terminal_shell_empty')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
    }
  }

  @Builder
  MoreEntry() {
    Button() {
      Text($r('app.string.mobile_terminal_more'))
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
    }
    .height(32)
    .padding({ left: 8, right: 8 })
    .backgroundColor(Light.SURFACE_ALT)
    .borderRadius(RADIUS_TILE)
    .focusOnTouch(false)
    .enabled(!this.renaming)
    .accessibilityText($r('app.string.mobile_terminal_more_accessibility'))
    .onClick((): void => { this.openOptions(); })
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

        this.MoreEntry()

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
        Row() {
          MobileSheetActions({ actionHeight: 36 }) {
            Row({ space: 6 }) {
              Button() {
                Text($r('app.string.mobile_terminal_rename_confirm'))
                  .fontSize(13).maxLines(1).minFontSize(11).maxFontSize(13)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(Color.White)
              }
              .height(36)
              .layoutWeight(1).padding(0)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .borderRadius(18)
              .focusOnTouch(false)
              .enabled(!this.renaming)
              .accessibilityText($r('app.string.mobile_terminal_rename_confirm'))
              .onClick((): void => { this.confirmRename(); })
              Button() {
                Text($r('app.string.mobile_terminal_rename_cancel'))
                  .fontSize(13).maxLines(1).minFontSize(11).maxFontSize(13)
                  .fontColor(Light.TEXT_SECONDARY)
              }
              .height(36)
              .layoutWeight(1).padding(0)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .borderRadius(18)
              .focusOnTouch(false)
              .enabled(!this.renaming)
              .accessibilityText($r('app.string.mobile_terminal_rename_cancel'))
              .onClick((): void => { this.cancelRename(); })
            }.width('100%')
          }
        }.width(132)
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

  @Builder
  AgentChoices() {
    if (this.hasChoices()) {
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.agents, (item: AgentShell) => {
            if (!this.hasAgent(item.id)) {
              Button() {
                Row({ space: 7 }) {
                  SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(12).fontColor([Light.ACCENT])
                  Text(item.title || $r('app.string.mobile_terminal_agent')).fontSize(14).fontColor(Light.TEXT)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: 168 })
                  Text(item.control === 'agent' ? $r('app.string.mobile_terminal_agent') : $r('app.string.mobile_terminal_user_active'))
                    .fontSize(12).fontColor(Light.ACCENT)
                  if (this.sandboxKnown(item.sandboxMode ?? '')) {
                    Text(this.sandboxLabel(item.sandboxMode ?? ''))
                      .fontSize(11).fontColor(Light.TEXT_SECONDARY).maxLines(1)
                  }
                }
              }.height(38).padding({ left: 12, right: 12 }).backgroundColor(Light.ACCENT_SOFT)
              .enabled(!this.renaming && this.tabs.length < MAX_TERMINALS)
              .onClick((): void => { this.viewAgent(item); })
            }
          }, (item: AgentShell): string => item.id + ':' + item.title + ':' + item.control + ':' +
            (item.sandboxMode ?? ''))
        }
      }.height(40).width('100%').align(Alignment.Start).scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
    }
  }

  private hasChoices(): boolean {
    return this.agents.some((item: AgentShell): boolean => !this.hasAgent(item.id));
  }

  private hasAgent(id: string): boolean {
    return this.tabs.some((tab: MobileTerminalTab): boolean => tab.agentId === id);
  }

  @Builder
  CleanupNotice() {
    if ((this.cleanupPending > 0 || this.cleanupBusy) && this.sessionId.length > 0 &&
      this.cleanupHost === this.hostId && this.cleanupSession === this.sessionId &&
      !this.cleanupBlocked()) {
      Row({ space: 10 }) {
        Text($r('app.string.mobile_terminal_cleanup_hint'))
          .fontSize(12).lineHeight(17).fontColor(Light.DANGER)
          .layoutWeight(1).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Button() {
          if (this.cleanupBusy) {
            LoadingProgress().width(18).height(18).color(Color.White)
          } else {
            Text($r('app.string.mobile_terminal_cleanup_retry')).fontSize(13).fontColor(Color.White)
          }
        }
          .height(32).fontSize(13).fontColor(Color.White).padding({ left: 12, right: 12 })
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.DANGER)
          .systemMaterial(actionButtonMaterial(dangerTint()))
          .focusOnTouch(false)
          .enabled(!this.cleanupBusy)
          .accessibilityText($r('app.string.mobile_terminal_cleanup_retry'))
          .onClick((): void => { this.retryCleanup(); })
      }
      .width('100%')
      .constraintSize({ minHeight: 40 })
      .padding({ left: 12, right: 8, top: 4, bottom: 4 })
      .alignItems(VerticalAlign.Center)
      .backgroundColor(Light.DANGER_SOFT)
      .borderRadius(RADIUS_TILE)
    }
  }

  @Builder
  TerminalOptions() {
    Column() {
      Scroll() {
        Column() {
          this.CleanupNotice()
          if (this.editingId.length > 0) {
            this.RenameEditor(this.editingId)
          } else if (this.activeTab() !== undefined) {
            Row({ space: 12 }) {
              Stack() {
                SymbolGlyph($r('sys.symbol.square_and_pencil')).fontSize(18).fontColor([Light.ICON])
              }.width(28).height(28)
              Text($r('app.string.mobile_terminal_rename'))
                .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .width('100%')
            .constraintSize({ minHeight: 52 })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(14)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .enabled(this.renameAvailable())
            .opacity(this.renameAvailable() ? 1 : 0.4)
            .accessibilityText($r('app.string.mobile_terminal_rename_accessibility'))
            .onClick((): void => { this.startRename(); })
          }

          Row({ space: 12 }) {
            Stack() {
              WebUiIcon({ glyph: WebUiGlyph.TERMINAL, iconSize: 18, color: Light.ICON, strokeWidth: 1.2 })
            }.width(28).height(28)
            Text($r('app.string.mobile_terminal_shell'))
              .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).layoutWeight(1)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .width('100%')
          .constraintSize({ minHeight: 52 })
          .padding({ left: 16, right: 16 })
          .alignItems(VerticalAlign.Center)
          .borderRadius(14)
          .backgroundColor(Color.Transparent)
          .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
          .enabled(!this.editingId.length && this.tabs.length < MAX_TERMINALS && !!this.sessionId)
          .opacity(!this.editingId.length && this.tabs.length < MAX_TERMINALS && !!this.sessionId ? 1 : 0.4)
          .onClick((): void => { this.toggleShells(); })

          if (this.shellMode === 'ready') {
            ForEach(this.shellOptions, (shell: MobileTerminalShell) => {
              Row({ space: 12 }) {
                Stack() {
                  WebUiIcon({ glyph: WebUiGlyph.TERMINAL, iconSize: 18, color: Light.TEXT_SECONDARY, strokeWidth: 1.2 })
                }.width(28).height(28)
                Column({ space: 2 }) {
                  Text(shell.name)
                    .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                  Text(shell.path)
                    .fontSize(12).fontColor(Light.TEXT_SECONDARY).maxLines(1)
                    .textOverflow({ overflow: TextOverflow.Ellipsis })
                }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              }
              .width('100%')
              .constraintSize({ minHeight: 52 })
              .padding({ left: 16, right: 16 })
              .alignItems(VerticalAlign.Center)
              .borderRadius(14)
              .backgroundColor(Color.Transparent)
              .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
              .accessibilityText(shell.name + ' · ' + shell.path)
              .onClick((): void => { this.launchShell(shell); })
            }, (shell: MobileTerminalShell): string => shell.path)
          } else if (this.shellMode) {
            Text(this.shellMode === 'loading' ? $r('app.string.mobile_terminal_shell_loading') :
              $r('app.string.mobile_terminal_shell_empty'))
              .width('100%')
              .padding({ left: 16, right: 16, top: 8, bottom: 8 })
              .fontSize(13).fontColor(Light.TEXT_SECONDARY)
          }

          if (this.showHistoryToolbar() && (this.historyCount > 0 || this.browsing)) {
            Row({ space: 12 }) {
              Stack() {
                SymbolGlyph($r('sys.symbol.chevron_up')).fontSize(18).fontColor([Light.ICON])
              }.width(28).height(28)
              Text($r('app.string.mobile_terminal_prev'))
                .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).layoutWeight(1)
            }
            .width('100%')
            .constraintSize({ minHeight: 52 })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(14)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .enabled(this.historyCount > 0 && (this.canWrite || this.phase === 'readonly') && !this.waiting)
            .opacity(this.historyCount > 0 && (this.canWrite || this.phase === 'readonly') && !this.waiting ? 1 : 0.4)
            .accessibilityText($r('app.string.mobile_terminal_prev_accessibility'))
            .onClick((): void => { this.recallPrevious(); this.page = ''; })

            Row({ space: 12 }) {
              Stack() {
                SymbolGlyph($r('sys.symbol.chevron_down')).fontSize(18).fontColor([Light.ICON])
              }.width(28).height(28)
              Text($r('app.string.mobile_terminal_next'))
                .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).layoutWeight(1)
            }
            .width('100%')
            .constraintSize({ minHeight: 52 })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(14)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .enabled(this.browsing && (this.canWrite || this.phase === 'readonly') && !this.waiting)
            .opacity(this.browsing && (this.canWrite || this.phase === 'readonly') && !this.waiting ? 1 : 0.4)
            .accessibilityText($r('app.string.mobile_terminal_next_accessibility'))
            .onClick((): void => { this.recallNext(); this.page = ''; })
          }

          if (this.transcript.length > 0) {
            Row({ space: 12 }) {
              Stack() {
                SymbolGlyph($r('sys.symbol.xmark')).fontSize(18).fontColor([Light.ICON])
              }.width(28).height(28)
              Text($r('app.string.mobile_terminal_clear'))
                .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).layoutWeight(1)
            }
            .width('100%')
            .constraintSize({ minHeight: 52 })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(14)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .accessibilityText($r('app.string.mobile_terminal_clear_accessibility'))
            .onClick((): void => { this.clearDisplay(); this.page = ''; })
          }

          if (this.phase === 'ready' && this.followEnd && !this.confirmReturn) {
            Row({ space: 12 }) {
              Stack() {
                SymbolGlyph($r('sys.symbol.arrow_counterclockwise')).fontSize(18).fontColor([Light.ICON])
              }.width(28).height(28)
              Text($r('app.string.mobile_terminal_reconnect'))
                .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).layoutWeight(1)
            }
            .id('mobile-terminal-refresh')
            .width('100%')
            .constraintSize({ minHeight: 52 })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(14)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .enabled(!this.waiting && !this.renaming && !this.editingId)
            .opacity(!this.waiting && !this.renaming && !this.editingId ? 1 : 0.4)
            .accessibilityText($r('app.string.mobile_terminal_refresh'))
            .onClick(this.reconnectAction(this.activeTab()))
          }

          if (!this.tabs.length && !this.agents.length && this.bundle) {
            Row({ space: 12 }) {
              Stack() {
                WebUiIcon({ glyph: WebUiGlyph.TERMINAL, iconSize: 18, color: Light.ICON, strokeWidth: 1.2 })
              }.width(28).height(28)
              Column({ space: 3 }) {
                Text($r('app.string.mobile_terminal_agent_feature'))
                  .fontSize(15).fontWeight(500).letterSpacing(0.1).fontColor(Light.TEXT).maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                Text(this.bundleStatus === 'failed' ? $r('app.string.mobile_terminal_change_failed') :
                  this.bundleStatus === 'restart' ? $r('app.string.mobile_terminal_restart') :
                    $r('app.string.mobile_terminal_agent_hint'))
                  .fontSize(12).lineHeight(17).fontColor(Light.TEXT_SECONDARY)
              }.layoutWeight(1).alignItems(HorizontalAlign.Start)
              if (this.bundleStatus === 'busy') {
                LoadingProgress().width(26).height(26).color(Light.ACCENT)
              } else {
                Text(this.bundle === 'on' ? $r('app.string.mobile_terminal_disable') : $r('app.string.mobile_terminal_enable'))
                  .fontSize(14).fontColor(Light.ACCENT)
              }
            }
            .width('100%')
            .constraintSize({ minHeight: 52 })
            .padding({ left: 16, right: 16, top: 8, bottom: 8 })
            .alignItems(VerticalAlign.Center)
            .borderRadius(14)
            .backgroundColor(Color.Transparent)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .enabled(this.bundleStatus !== 'busy')
            .onClick((): void => { this.changeBundle(); })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .onAreaChange((_old: Area, area: Area): void => { this.onOptionsHeight?.(Number(area.height)); })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Off)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, bottom: 14 })
    .translate({ x: this.optionsOpen() ? '0%' : '28%' })
    .scale({
      x: this.optionsOpen() ? 1 : 0.96,
      y: this.optionsOpen() ? 1 : 0.96
    })
    .opacity(this.optionsOpen() ? 1 : 0)
    .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
    .hitTestBehavior(this.optionsOpen() ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
  }

  @Builder
  TerminalFind() {
    Column() {
      if (this.findPage !== undefined) {
        MobileFileReader({
          page: this.findSource(), searchOnly: true, readOnly: true, terminalSearch: true,
          terminalNewer: this.findNewer,
          onQuoteMatches: (page: FilePreview, text: string): void => { this.quoteMatches(page, text); },
          onRefreshTerminal: (): void => { this.refreshFind(); },
          codeFamily: this.terminalTextFamily(),
          onCloseSearch: (): void => { this.closeFind(); }
        })
          .width('100%')
          .height('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 16, right: 16, bottom: 14 })
    .translate({ x: this.findOpen() ? '0%' : '28%' })
    .scale({
      x: this.findOpen() ? 1 : 0.96,
      y: this.findOpen() ? 1 : 0.96
    })
    .opacity(this.findOpen() ? 1 : 0)
    .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
    .hitTestBehavior(this.findOpen() ? HitTestMode.Default : HitTestMode.None)
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column({ space: 8 }) {
        this.AgentChoices()
        if (this.tabs.length > 0) {
          this.TerminalTabs()
        } else {
          Row({ space: 8 }) {
            Text(this.hostId ? $r('app.string.mobile_terminal_remote_title') : $r('app.string.mobile_terminal_idle_title')).fontSize(15).fontWeight(500)
              .fontColor(Light.TEXT).layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            this.MoreEntry()
          }.width('100%').height(38).alignItems(VerticalAlign.Center)
        }

        if (this.phase === 'idle') {
          Text(this.hostId ? $r('app.string.mobile_terminal_remote') : $r('app.string.mobile_terminal_local'))
            .fontSize(13).lineHeight(19).fontColor(Light.TEXT_SECONDARY).width('100%')
        } else {
          Row({ space: 8 }) {
            Text(this.statusLabel()).layoutWeight(1)
              .fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor(this.phase === 'ready' ? Light.SUCCESS : Light.TEXT)
            if (this.sandboxKnown(this.sandboxMode)) {
              Text(this.sandboxLabel(this.sandboxMode))
                .fontSize(12).fontColor(Light.TEXT_SECONDARY)
                .constraintSize({ maxWidth: 84 })
            }
            if (this.transcript.length > 0) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.magnifyingglass'))
                  .fontSize(16).fontColor([Light.TEXT_SECONDARY])
              }
              .width(32).height(32).padding(0)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .focusOnTouch(false)
              .enabled(!this.renaming && !this.editingId.length)
              .accessibilityText($r('app.string.mobile_terminal_find'))
              .onClick((): void => { this.openFind(); })
            }
            if (!this.followEnd && this.showHistoryToolbar()) {
              Button(this.newer ? $r('app.string.mobile_terminal_latest') : $r('app.string.mobile_terminal_bottom'))
                .height(28).padding({ left: 10, right: 10 })
                .fontSize(13).fontColor(Light.ACCENT)
                .backgroundColor(Light.SURFACE_ALT).focusOnTouch(false)
                .onClick((): void => { this.resumeOutput(); })
            }
            if (this.phase === 'disconnected' || this.phase === 'unconfirmed' || this.phase === 'readonly') {
              Button(this.phase === 'readonly' ? $r('app.string.mobile_terminal_claim') :
                $r('app.string.mobile_terminal_reconnect'))
                .height(34).fontSize(14).fontColor(Light.ACCENT)
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT_SOFT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .focusOnTouch(false).enabled(!this.waiting && !this.renaming && !this.editingId)
                .onClick(this.reconnectAction(this.activeTab()))
            }
          }.width('100%').alignItems(VerticalAlign.Center)
        }

        this.CleanupNotice()

        if (this.phase === 'idle') {
          Blank().layoutWeight(1)
      } else {
        Scroll(this.transcriptScroller) {
          Column({ space: 10 }) {
            if (this.directory.length > 0 && !this.activeTab()?.agentId) {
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
              Text() {
                if (this.runs.length > 0) {
                  ForEach(this.runs, (run: CommandRun) => {
                    if (run.href) {
                      Span(run.text).fontColor(Light.ACCENT)
                        .fontWeight(run.bold ? FontWeight.Bold : FontWeight.Normal)
                        .decoration({ type: TextDecorationType.Underline })
                        .onClick((): void => { this.confirmOutputLink(run); })
                    } else {
                      Span(run.text).fontColor(runColor(run.color))
                        .fontWeight(run.bold ? FontWeight.Bold : FontWeight.Normal)
                    }
                  })
                } else {
                  Span(this.transcript)
                }
              }
                .width('100%')
                .fontFamily(this.terminalTextFamily())
                .fontSize(this.terminalTextSize())
                .lineHeight(this.terminalLineHeight())
                .fontColor(Light.TEXT)
                .copyOption(CopyOptions.LocalDevice)
                .editMenuOptions(this.outputMenu())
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
        .backgroundColor(Light.SURFACE_ALT)
        .border({ width: 0.5, color: Light.TILE_BORDER })
        .borderRadius(RADIUS_TILE)
        .padding(TERMINAL_OUTPUT_PADDING)
        .onWillScroll((_x: number, _y: number, _state: ScrollState, source: ScrollSource): void => {
          this.beginMove(source);
        })
        .onDidScroll((_x: number, _y: number, _state: ScrollState): void => { this.recordPosition(); })
        .onAreaChange((before: Area, after: Area): void => {
          if (before.height !== after.height) { this.positionTranscript(); }
          this.recordOutputArea(after);
        })

      }

      if (this.confirmReturn) {
        Text($r('app.string.mobile_terminal_confirm_hint')).fontSize(14).fontColor(Light.TEXT).width('100%')
      } else if (this.canWrite || this.phase === 'readonly') {
        ForEach([this.activeId], (tabId: string) => {
          this.TerminalComposer(tabId)
        }, (tabId: string): string => tabId)
      }

      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 10 }) {
          if (this.returnable) {
            Button(this.confirmReturn ? $r('app.string.mobile_terminal_confirm') : $r('app.string.mobile_terminal_return'))
              .layoutWeight(2).height(44).fontSize(14).fontColor(Color.White)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint())).enabled(!this.waiting)
              .onClick((): void => { this.returnToAgent(this.confirmReturn === this.activeId); })
          }
          if (this.confirmReturn) {
            Button($r('app.string.mobile_terminal_rename_cancel')).layoutWeight(1).height(44).fontSize(14)
              .fontColor(neutralText()).backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint())).onClick((): void => { this.confirmReturn = ''; })
          } else if (this.shelf && this.tabs.length > 0) {
            Button($r('app.string.mobile_terminal_minimize'))
              .layoutWeight(1).height(44).fontSize(15).padding(0).fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .enabled(!this.renaming && !this.editingId.length)
              .onClick((): void => { this.minimize(); })
          }
          if (this.activeTab()?.agentId && !this.confirmReturn) {
            Button($r('app.string.mobile_terminal_detach')).layoutWeight(1).height(44).fontSize(14)
              .fontColor(neutralText()).padding(0)
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint())).enabled(!this.waiting)
              .onClick((): void => {
                const tab = this.activeTab();
                if (tab?.agentId) {
                  this.closeActive();
                  if (this.holdsTab(tab)) { this.removeTab(tab.id); }
                }
              })
          } else if (!this.confirmReturn) {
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
          }
        }.width('100%')
      }
      }
      .width('100%')
      .height('100%')
      .padding({ left: 16, right: 16, bottom: 14 })
      .visibility(this.findOpen() ? Visibility.Hidden : Visibility.Visible)
      .enabled(!this.findOpen())
      .translate({ x: this.optionsOpen() ? '-28%' : '0%' })
      .scale({
        x: this.optionsOpen() ? 0.96 : 1,
        y: this.optionsOpen() ? 0.96 : 1
      })
      .opacity(this.optionsOpen() ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.optionsOpen() || this.findOpen() ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)

      this.TerminalOptions()
      this.TerminalFind()
    }
    .width('100%')
    .height('100%')
    .clip(true)
  }
}