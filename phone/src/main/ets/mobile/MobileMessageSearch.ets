/** 详情页查找仅用当前会话的可见正文。跨会话搜索只由用户选择，主机结果没有消息位置。 */
import { SessionHub, Speaker, TrajectoryKind } from 'appstate';
import type { HubSnapshot, SessionListItem, TrajectoryItem } from 'appstate';
import { getArray, getBoolean, getString } from 'connection';
import type { RpcResult } from 'connection';
import { sessionSearchUnavailable } from 'dshcompat';
import { sessionCwdLabel, sessionTitle } from './MobileHelpers';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light } from './MobileTheme';

interface MessageHit {
  id: string;
  title: string;
  snippet: string;
  generation: number;
  messageId?: string;
  speaker?: Speaker;
}

function searchableSession(item: SessionListItem): boolean {
  return !!item.id && !!item.cwd && item.origin !== 'subagent' && item.origin !== 'side';
}

/** 只查会话气泡正文，不读取附件、思考、内部提醒或委派内容。 */
function visibleMessage(item: TrajectoryItem): string {
  if (!item.id || item.kind !== TrajectoryKind.MESSAGE || item.internal || item.relayKind
    || item.body.trimStart().startsWith('<system-reminder>')) { return ''; }
  if (item.speaker === Speaker.ASSISTANT) { return item.body; }
  if (item.speaker !== Speaker.USER) { return ''; }
  const text: string = item.userText ?? item.body;
  return text.trimStart().startsWith('<system-reminder>') ? '' : text;
}

/** 转义后按字面量查找，保留原文中的偏移，避免大小写转换改变 UTF-16 长度。 */
function literalQuery(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'i');
}

function matchedSnippet(item: TrajectoryItem, pattern: RegExp): string {
  const text: string = visibleMessage(item);
  const index: number = text.search(pattern);
  if (index < 0) { return ''; }
  let start: number = Math.max(0, index - 56);
  let end: number = Math.min(text.length, start + 232);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text.charAt(start))) { start--; }
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) { end++; }
  return (start > 0 ? '…' : '') + maskedDisplay(text).substring(start, end) + (end < text.length ? '…' : '');
}

@Component
export struct MobileMessageSearch {
  @Prop seedQuery: string = '';
  @Prop @Watch('reset') currentConversation: boolean = false;
  @Prop @Watch('reset') archivedOnly: boolean = false;
  @Prop @Watch('reset') owner: string = '';
  @Prop @Watch('reset') active: boolean = false;
  onOpen: (item: SessionListItem) => void = (_item: SessionListItem): void => {};
  onLocate: (item: SessionListItem, messageId: string) => void =
    (_item: SessionListItem, _messageId: string): void => {};

  @State private query: string = '';
  @State private hits: MessageHit[] = [];
  @State private phase: string = 'idle';
  @State private more: boolean = false;
  @State private localOnly: boolean = false;
  @State private noIndex: boolean = false;
  private hub: SessionHub = SessionHub.shared();
  private mounted: boolean = false;
  private timer: number = -1;
  private generation: number = 0;
  private host: number = -1;
  private selected: string = '';

  aboutToAppear(): void {
    this.mounted = true;
    this.reset();
    if (this.seedQuery) { this.change(this.seedQuery, true); }
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.invalidate();
  }

  private invalidate(): void {
    this.generation++;
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
  }

  private reset(): void {
    this.invalidate();
    this.host = this.hub.terminalHostRevision();
    this.selected = this.hub.snapshot().selectedSessionId;
    this.localOnly = this.currentConversation;
    this.noIndex = false;
    this.query = '';
    this.hits = [];
    this.more = false;
    this.phase = 'idle';
  }

  private setScope(local: boolean): void {
    if (!this.currentConversation || this.localOnly === local || !this.current(this.generation)) { return; }
    this.localOnly = local;
    // 不把只供本机查找的文字带入全局请求。
    this.change(local ? this.query : '', false);
  }

  /** 主界面按帧更新快照。等待防抖、RPC 或点击旧卡片期间应直接复查 Hub。 */
  private current(generation: number): HubSnapshot | undefined {
    if (!this.mounted || !this.active || generation !== this.generation
      || this.host !== this.hub.terminalHostRevision()) { return undefined; }
    const snapshot: HubSnapshot = this.hub.snapshot();
    return this.selected === snapshot.selectedSessionId ? snapshot : undefined;
  }

  private change(text: string, immediate: boolean): void {
    if (!this.mounted || !this.active || this.host !== this.hub.terminalHostRevision()) { return; }
    const query: string = text.trim();
    if (immediate && this.phase === 'loading' && this.timer < 0 && this.query.trim() === query) { return; }
    this.invalidate();
    this.query = text;
    this.hits = [];
    this.more = false;
    if (!query) {
      this.phase = 'idle';
      return;
    }
    if (query.length > 500 || query.includes('\u0000')) {
      this.phase = 'invalid';
      return;
    }
    this.phase = 'loading';
    const generation: number = this.generation;
    if (immediate) {
      this.search(query, generation);
    } else {
      this.timer = setTimeout((): void => {
        this.timer = -1;
        this.search(query, generation);
      }, 260);
    }
  }

  private async search(query: string, generation: number): Promise<void> {
    const before: HubSnapshot | undefined = this.current(generation);
    if (!before) { return; }
    if (!before.connected || !before.sessions.some(searchableSession)) {
      this.phase = before.connected ? 'unlisted' : 'offline';
      return;
    }
    try {
      if (this.localOnly) {
        this.findLoaded(before, query, generation);
        return;
      }
      if (this.noIndex) {
        this.findTitles(before, query, generation);
        return;
      }
      const result: RpcResult | undefined = await this.hub.searchSessionMessages(query);
      const latest: HubSnapshot | undefined = this.current(generation);
      if (!latest) { return; }
      if (!latest.connected) {
        this.phase = 'offline';
      } else if (result && !result.ok && sessionSearchUnavailable(result.error)) {
        this.noIndex = true;
        this.findTitles(latest, query, generation);
      } else if (!result || !result.ok) {
        this.phase = 'failed';
      } else {
        this.accept(result, latest, generation);
      }
    } catch {
      if (this.current(generation)) { this.phase = 'failed'; }
    }
  }

  private findLoaded(snapshot: HubSnapshot, query: string, generation: number): void {
    const session: SessionListItem | undefined = snapshot.sessions.find((item: SessionListItem): boolean =>
      item.id === this.selected && searchableSession(item));
    if (!this.currentConversation || !session) {
      this.phase = 'unlisted';
      return;
    }
    const pattern: RegExp = literalQuery(query);
    const hits: MessageHit[] = [];
    for (let i: number = snapshot.trajectory.length - 1; i >= 0; i--) {
      const item: TrajectoryItem = snapshot.trajectory[i];
      const snippet: string = matchedSnippet(item, pattern);
      if (!snippet) { continue; }
      if (hits.length === 20) {
        this.more = true;
        break;
      }
      hits.push({ id: session.id, title: maskedDisplay(sessionTitle(session)), snippet: snippet, generation: generation,
        messageId: item.id, speaker: item.speaker });
    }
    this.hits = hits;
    this.phase = hits.length > 0 ? 'ready' : 'empty';
  }

  /** 主机未启用全文索引时只查询现有目录，不枚举会话历史。 */
  private findTitles(snapshot: HubSnapshot, query: string, generation: number): void {
    const key: string = query.toLowerCase();
    const labels: Map<string, string> = new Map<string, string>();
    for (const workspace of snapshot.workspaceRows) {
      if (workspace.title && !labels.has(workspace.path)) {
        labels.set(workspace.path, workspace.title);
      }
    }
    const archived: Set<string> = new Set<string>(snapshot.archivedSessionIds);
    const hits: MessageHit[] = [];
    for (const item of snapshot.sessions) {
      if (!searchableSession(item) || item.blank || archived.has(item.id) !== this.archivedOnly) { continue; }
      const label: string = labels.get(item.cwd) ?? sessionCwdLabel(item.cwd.replace(/\\/g, '/'));
      if (!item.title.toLowerCase().includes(key) && !label.toLowerCase().includes(key)
        && !item.id.toLowerCase().includes(key)) { continue; }
      if (hits.length === 20) {
        this.more = true;
        break;
      }
      hits.push({ id: item.id, title: maskedDisplay(sessionTitle(item)), snippet: maskedDisplay(label), generation: generation });
    }
    this.hits = hits;
    this.phase = hits.length > 0 ? 'ready' : 'unsupported';
  }

  private accept(result: RpcResult, snapshot: HubSnapshot, generation: number): void {
    const items: Object[] | undefined = getArray(result.value, 'items');
    const hasMore: boolean | undefined = getBoolean(result.value, 'hasMore');
    if (!items || hasMore === undefined || items.length > 20) {
      this.phase = 'failed';
      return;
    }
    const hits: MessageHit[] = [];
    for (const row of items) {
      const id: string = getString(row, 'sessionId') ?? '';
      const snippet: string = getString(row, 'snippet') ?? '';
      if (!id || !snippet || snippet.length > 480) {
        this.phase = 'failed';
        return;
      }
      const item: SessionListItem | undefined = snapshot.sessions.find((entry: SessionListItem): boolean =>
        entry.id === id && searchableSession(entry));
      if (item && !hits.some((previous: MessageHit): boolean => previous.id === id)) {
        hits.push({ id: id, title: maskedDisplay(sessionTitle(item)), snippet: maskedDisplay(snippet), generation: generation });
      }
    }
    this.hits = hits;
    this.more = hasMore;
    this.phase = hits.length > 0 ? 'ready' : items.length > 0 ? 'unlisted' : 'empty';
  }

  private choose(hit: MessageHit): void {
    const latest: HubSnapshot | undefined = this.current(hit.generation);
    if (!latest || this.phase !== 'ready') { return; }
    const item: SessionListItem | undefined = latest.sessions.find((entry: SessionListItem): boolean =>
      entry.id === hit.id && searchableSession(entry));
    if (latest.connected && item && hit.messageId !== undefined) {
      const message: TrajectoryItem | undefined = latest.trajectory.find((entry: TrajectoryItem): boolean =>
        entry.id === hit.messageId);
      if (!this.localOnly || !this.currentConversation || this.selected !== hit.id || !message
        || message.speaker !== hit.speaker || matchedSnippet(message, literalQuery(this.query.trim())) !== hit.snippet) {
        this.change(this.query, true);
        return;
      }
      this.reset();
      this.onLocate(item, hit.messageId);
    } else if (latest.connected && item && (!this.noIndex || (!item.blank
      && latest.archivedSessionIds.includes(item.id) === this.archivedOnly))) {
      this.reset();
      this.onOpen(item);
    } else {
      this.invalidate();
      this.hits = [];
      this.more = false;
      this.phase = latest.connected ? 'unlisted' : 'offline';
    }
  }

  private statusLabel(): Resource {
    switch (this.phase) {
      case 'loading': return $r('app.string.mobile_message_search_loading');
      case 'empty': return this.localOnly ? $r('app.string.mobile_message_search_local_empty') :
        $r('app.string.mobile_message_search_empty');
      case 'invalid': return $r('app.string.mobile_message_search_invalid');
      case 'offline': return $r('app.string.mobile_message_search_offline');
      case 'unlisted': return $r('app.string.mobile_message_search_unlisted');
      case 'unsupported': return $r('app.string.mobile_message_search_unsupported');
      case 'failed': return $r('app.string.mobile_message_search_failed');
      default: return this.localOnly ? $r('app.string.mobile_message_search_local_hint') :
        this.noIndex ? $r('app.string.mobile_message_search_metadata') : $r('app.string.mobile_message_search_hint');
    }
  }

  build() {
    Column({ space: 10 }) {
      if (this.currentConversation) {
        Row({ space: 5 }) {
          Button($r('app.string.mobile_message_search_current'))
            .layoutWeight(1).height(36).fontSize(14)
            .fontColor(this.localOnly ? Light.ACCENT : Light.TEXT_SECONDARY)
            .backgroundColor(this.localOnly ? Light.ACCENT_SOFT : Color.Transparent)
            .onClick((): void => { this.setScope(true); })
          Button($r('app.string.mobile_message_search_all'))
            .layoutWeight(1).height(36).fontSize(14)
            .fontColor(this.localOnly ? Light.TEXT_SECONDARY : Light.ACCENT)
            .backgroundColor(this.localOnly ? Color.Transparent : Light.ACCENT_SOFT)
            .onClick((): void => { this.setScope(false); })
        }
        .width('100%')
      }
      Search({ value: this.query, placeholder: !this.localOnly && this.noIndex
        ? $r('app.string.mobile_message_search_metadata') : $r('app.string.mobile_message_search_placeholder') })
        .id('messageSearchInput')
        .width('100%')
        .height(44)
        .backgroundColor(Light.FIELD_BG)
        .fontColor(Light.TEXT)
        .placeholderColor(Light.TEXT_TERTIARY)
        .onChange((text: string): void => { this.change(text, false); })
        .onSubmit((text: string): void => { this.change(text, true); })
      if (this.localOnly && this.phase !== 'idle') {
        Text($r('app.string.mobile_message_search_local_scope')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      } else if (!this.localOnly && this.noIndex) {
        Text($r('app.string.mobile_message_search_fallback')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      }
      if (this.phase === 'ready') {
        if (this.more) {
          Text($r('app.string.mobile_message_search_more')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        }
        List({ space: 6 }) {
          ForEach(this.hits, (hit: MessageHit, index: number) => {
            ListItem() {
              Column({ space: 5 }) {
                if (hit.messageId !== undefined) {
                  Row({ space: 5 }) {
                    Text((index + 1).toString()).fontSize(13).fontColor(Light.TEXT_TERTIARY)
                    Text(hit.speaker === Speaker.USER ? $r('app.string.mobile_message_search_question') :
                      $r('app.string.mobile_message_search_reply'))
                      .fontSize(15).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
                  }
                } else {
                  Text(hit.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                }
                Text(hit.snippet).fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Start)
              .padding(13)
              .borderRadius(15)
              .backgroundColor(Light.SURFACE_ALT)
              .accessibilityGroup(true)
              .onClick((): void => { this.choose(hit); })
            }
          }, (hit: MessageHit): string => hit.generation + '/' + (hit.messageId ?? hit.id))
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Auto)
      } else {
        Row({ space: 8 }) {
          if (this.phase === 'loading') {
            LoadingProgress().width(18).height(18).color(Light.ACCENT)
          }
          Text(this.statusLabel()).fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY)
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .justifyContent(FlexAlign.Center)
        .padding(12)
        if (this.phase === 'failed' || this.phase === 'offline' || this.phase === 'unlisted') {
          Button($r('app.string.mobile_message_search_retry'))
            .fontSize(14)
            .fontColor(Light.ACCENT)
            .backgroundColor(Light.ACCENT_SOFT)
            .onClick((): void => { this.change(this.query, true); })
        }
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 14, right: 14, top: 6, bottom: 16 })
  }
}
