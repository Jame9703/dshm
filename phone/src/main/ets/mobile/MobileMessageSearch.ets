/** 详情页查找仅用当前会话的可见正文。跨会话搜索只由用户选择，主机结果没有消息位置。 */
import { SessionHub, Speaker, TrajectoryKind } from 'appstate';
import type { HubSnapshot, SessionListItem, TrajectoryItem } from 'appstate';
import { getArray, getBoolean, getString } from 'connection';
import type { RpcResult } from 'connection';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { MobilePlanHistory } from './MobilePlanHistory';
import { MobileSheetActions } from './MobileSheetActions';
import { sessionSearchUnavailable } from 'dshcompat';
import { sessionCwdLabel, sessionTitle } from './MobileHelpers';
import { maskedDisplay } from './MobileSecretDisplay';
import { Light, neutralTint, neutralText } from './MobileTheme';

interface MessageHit {
  id: string;
  title: string;
  snippet: string;
  generation: number;
  messageId?: string;
  speaker?: Speaker;
  offset?: number;
  highlightStart?: number;
  highlightLength?: number;
  identity?: string;
}

interface SearchCursor {
  index: number;
  offset: number;
}

interface HitRange {
  start: number;
  end: number;
}

interface SnippetResult {
  snippet: string;
  highlightStart: number;
  highlightLength: number;
}

interface PageScan {
  hits: MessageHit[];
  more: boolean;
  startIndex: number;
  startOffset: number;
  nextIndex: number;
  nextOffset: number;
}

function searchableSession(item: SessionListItem): boolean {
  return !!item.id && !!item.cwd && item.origin !== 'subagent' && item.origin !== 'side';
}

/** 快照实际可承载的子代理追流模式：external 在 selectSubagent 被拒绝，其余未知模式归一为 unknown。 */
function openableSubagentMode(mode: string): boolean {
  return mode === 'continuable' || mode === 'one-shot' || mode === 'unknown';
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
  return new RegExp(text.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'gi');
}

/** 从指定 UTF-16 偏移开始查找下一处命中；调用前文本已遮蔽，偏移与原文等长。 */
function nextMatch(text: string, pattern: RegExp, from: number): HitRange | undefined {
  pattern.lastIndex = Math.max(0, from);
  const found: RegExpExecArray | null = pattern.exec(text);
  if (!found || found[0].length === 0) { return undefined; }
  const start: number = found.index;
  return { start: start, end: start + found[0].length };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xD800 && code <= 0xDBFF;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xDC00 && code <= 0xDFFF;
}

/** 只整理短摘要。匹配与定位始终使用脱敏原文中的偏移，输出只取自脱敏片段。 */
function cleanAssistantSnippet(part: SnippetResult, source: string, origin: number): SnippetResult {
  const text = part.snippet;
  if ((!text.includes('`') && !text.includes('**')) || /\\[`*]|``/.test(text)) { return part; }
  // 整段消费行内代码，避免把代码中的 ** 当作加粗。嵌套、断行及不完整的标记保留。
  const pairs = /`[^`\r\n]+`|\*\*[^*`\r\n]+\*\*/g;
  const start = part.highlightStart;
  const end = start + part.highlightLength;
  let cursor = 0;
  let shift = 0;
  let result = '';
  let hit: RegExpExecArray | null = pairs.exec(text);
  while (hit !== null) {
    const left = hit.index;
    const right = left + hit[0].length;
    const width = text[left] === '`' ? 1 : 2;
    const inner = text.substring(left + width, right - width);
    const touchesMarker = (start < left + width && end > left) || (start < right && end > right - width);
    // 星号可能来自口令遮蔽，也可能是更长标记的一部分。
    const bold = width === 2;
    const ambiguous = bold && (text[left - 1] === '*' || text[right] === '*' ||
      source.slice(origin + left, origin + left + width) !== '**' ||
      source.slice(origin + right - width, origin + right) !== '**');
    if (!touchesMarker && !ambiguous && inner.trim() === inner) {
      result += text.substring(cursor, left) + inner;
      cursor = right;
      if (left < start) { shift += width; }
      if (right <= start) { shift += width; }
    }
    hit = pairs.exec(text);
  }
  if (cursor === 0) { return part; }
  return { snippet: result + text.substring(cursor), highlightStart: start - shift,
    highlightLength: part.highlightLength };
}

/**
 * 为单处命中生成紧凑片段：优先显示命中所在行，超长行按窗口截取；
 * 完整覆盖查询词，不拆分代理对，并记录高亮在片段中的位置。
 */
function hitSnippet(text: string, start: number, end: number, source: string, assistant: boolean): SnippetResult {
  const MAX_SPAN: number = 232;
  const CONTEXT_BEFORE: number = 56;
  let lineStart: number = start;
  let back: number = 0;
  while (lineStart > 0 && back <= MAX_SPAN) {
    if (text.charCodeAt(lineStart - 1) === 10) { break; }
    lineStart--;
    back++;
  }
  let lineEnd: number = end;
  let forward: number = 0;
  while (lineEnd < text.length && forward <= MAX_SPAN) {
    if (text.charCodeAt(lineEnd) === 10) { break; }
    lineEnd++;
    forward++;
  }
  let from: number;
  let to: number;
  if (lineEnd - lineStart <= MAX_SPAN && lineStart <= start && lineEnd >= end) {
    from = lineStart;
    to = lineEnd;
  } else {
    from = Math.max(0, start - CONTEXT_BEFORE);
    to = Math.min(text.length, from + MAX_SPAN);
    if (to < end) { to = Math.min(text.length, end + 24); }
    if (from > start) { from = start; }
  }
  if (to < end) { to = end; }
  if (from > start) { from = start; }
  if (from > 0 && from < text.length && isLowSurrogate(text.charCodeAt(from))) { from--; }
  if (to > 0 && to < text.length && isHighSurrogate(text.charCodeAt(to - 1))) { to++; }
  const prefix: string = from > 0 && text[from - 1] !== '\n' ? '…' : '';
  const suffix: string = to < text.length && text[to] !== '\n' ? '…' : '';
  const snippet: string = prefix + text.substring(from, to) + suffix;
  const part: SnippetResult = {
    snippet: snippet,
    highlightStart: prefix.length + start - from,
    highlightLength: end - start
  };
  if (!assistant) { return part; }
  return cleanAssistantSnippet(part, source, from - prefix.length);
}

@Component
export struct MobileMessageSearch {
  @Link page: string;
  @Link planTitle: string;
  @Link planHeight: number;
  planStatus: (item: TrajectoryItem) => string = (_item: TrajectoryItem): string => '';
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;
  @State private plans: boolean = false;
  @Prop seedQuery: string = '';
  @Prop historyOnly: boolean = false;
  @Prop @Watch('reset') currentConversation: boolean = false;
  @Prop @Watch('reset') archivedOnly: boolean = false;
  @Prop @Watch('reset') owner: string = '';
  @Prop @Watch('reset') active: boolean = false;
  onOpen: (item: SessionListItem) => void = (_item: SessionListItem): void => {};
  onLocate: (sessionId: string, messageId: string, offset: number) => void =
    (_sessionId: string, _messageId: string, _offset: number): void => {};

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
  private pageStartIndex: number = -1;
  private pageStartOffset: number = 0;
  private nextIndex: number = -1;
  private nextOffset: number = 0;
  @State private pageStack: SearchCursor[] = [];
  private cacheIndex: number = -1;
  private cacheId: string = '';
  private cacheSource: string = '';
  private cacheMasked: string = '';

  aboutToAppear(): void {
    this.mounted = true;
    this.reset();
    if (this.seedQuery && !this.historyStandalone()) { this.change(this.seedQuery, true); }
  }

  /** 仅当前会话允许 historyOnly 作为独立历史计划页。 */
  private historyStandalone(): boolean {
    return this.historyOnly && this.currentConversation;
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.invalidate();
    this.clearPages();
    this.hits = [];
    this.more = false;
    this.phase = 'idle';
  }

  private invalidate(): void {
    this.generation++;
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
  }

  private clearPages(): void {
    this.pageStartIndex = -1;
    this.pageStartOffset = 0;
    this.nextIndex = -1;
    this.nextOffset = 0;
    this.pageStack = [];
    this.cacheIndex = -1;
    this.cacheId = '';
    this.cacheSource = '';
    this.cacheMasked = '';
  }

  private localIdentity(snapshot: HubSnapshot): string {
    const selected: string = snapshot.selectedSessionId ?? '';
    const parent: string = snapshot.subagentParentId ?? '';
    const mode: string = snapshot.subagentMode ?? '';
    return selected + '\u0000' + parent + '\u0000' + mode;
  }

  /** 仅已打开且模式合法的子代理会话可以脱离会话列表进行本地查找。 */
  private localChild(snapshot: HubSnapshot): boolean {
    if (!this.currentConversation || !this.mounted || !this.active) { return false; }
    const selected: string = snapshot.selectedSessionId ?? '';
    if (!selected || selected !== this.selected) { return false; }
    const parent: string = snapshot.subagentParentId ?? '';
    if (!parent || parent === selected) { return false; }
    return openableSubagentMode(snapshot.subagentMode ?? '');
  }

  /** 普通会话仍须在可搜索列表中；已打开子会话无列表记录时使用快照中的标题字符串。 */
  private localTitle(snapshot: HubSnapshot): string | undefined {
    if (!this.currentConversation) { return undefined; }
    const selected: string = snapshot.selectedSessionId ?? '';
    if (!selected || selected !== this.selected) { return undefined; }
    if (snapshot.subagentParentId) {
      return this.localChild(snapshot) ? (snapshot.selectedTitle ?? '') : undefined;
    }
    const session = snapshot.sessions.find((item: SessionListItem): boolean =>
      item.id === selected && searchableSession(item));
    return session ? sessionTitle(session) : undefined;
  }

  private reset(): void {
    this.invalidate();
    this.clearPages();
    this.host = this.hub.terminalHostRevision();
    this.selected = this.hub.snapshot().selectedSessionId;
    if (this.page === 'planDocument') { this.page = ''; }
    this.planTitle = '';
    this.planHeight = 0;
    this.plans = this.historyStandalone();
    this.localOnly = this.currentConversation;
    this.noIndex = false;
    this.query = '';
    this.hits = [];
    this.more = false;
    this.phase = 'idle';
  }

  private showPlans(): void {
    if (this.historyStandalone() || !this.currentConversation || this.plans || !this.current(this.generation)) { return; }
    this.invalidate();
    this.clearPages();
    this.hits = [];
    this.phase = 'idle';
    this.plans = true;
    this.getUIContext().getFocusController().clearFocus();
  }

  private setScope(local: boolean): void {
    if (this.historyStandalone() || !this.currentConversation || (!this.plans && this.localOnly === local) || !this.current(this.generation)) { return; }
    this.plans = false;
    this.planHeight = 0;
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
    if (this.historyStandalone() || this.plans || !this.mounted || !this.active || this.host !== this.hub.terminalHostRevision()) { return; }
    const query: string = text.trim();
    if (immediate && this.phase === 'loading' && this.timer < 0 && this.query.trim() === query) { return; }
    this.invalidate();
    this.clearPages();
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
    if (!before.connected) {
      this.phase = 'offline';
      return;
    }
    if (!this.localOnly && !before.sessions.some(searchableSession)) {
      this.phase = 'unlisted';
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

  /** 复用最近一条消息的遮蔽文本，避免同一超大消息跨页时重复遮蔽扫描。 */
  private maskedMessage(index: number, item: TrajectoryItem, source: string): string {
    if (this.cacheIndex === index && this.cacheId === item.id && this.cacheSource === source) {
      return this.cacheMasked;
    }
    const masked: string = maskedDisplay(source);
    this.cacheIndex = index;
    this.cacheId = item.id;
    this.cacheSource = source;
    this.cacheMasked = masked;
    return masked;
  }

  /** 只扫描到当前页 20 条加一条前瞻，不保留全部命中，也不从最新消息重扫整份历史。 */
  private scanPage(snapshot: HubSnapshot, sessionId: string, sessionLabel: string, query: string,
    cursorIndex: number, cursorOffset: number, generation: number): PageScan {
    const hits: MessageHit[] = [];
    const pattern: RegExp = literalQuery(query);
    const title: string = maskedDisplay(sessionLabel);
    const identity: string = this.localIdentity(snapshot) + '\u0000' + sessionLabel;
    const top: number = Math.min(cursorIndex, snapshot.trajectory.length - 1);
    let startIndex: number = -1;
    let startOffset: number = 0;
    for (let index: number = top; index >= 0; index--) {
      const item: TrajectoryItem = snapshot.trajectory[index];
      const source: string = visibleMessage(item);
      if (!source) { continue; }
      const text: string = this.maskedMessage(index, item, source);
      let from: number = index === cursorIndex ? Math.max(0, cursorOffset) : 0;
      while (from <= text.length) {
        const range: HitRange | undefined = nextMatch(text, pattern, from);
        if (!range) { break; }
        if (hits.length === 20) {
          return {
            hits: hits, more: true, startIndex: startIndex, startOffset: startOffset,
            nextIndex: index, nextOffset: range.start
          };
        }
        if (hits.length === 0) {
          startIndex = index;
          startOffset = range.start;
        }
        const part: SnippetResult = hitSnippet(text, range.start, range.end, source,
          item.speaker === Speaker.ASSISTANT);
        hits.push({
          id: sessionId, title: title, snippet: part.snippet, generation: generation,
          messageId: item.id, speaker: item.speaker, offset: range.start,
          highlightStart: part.highlightStart, highlightLength: part.highlightLength,
          identity: identity
        });
        from = range.end > range.start ? range.end : range.start + 1;
      }
    }
    return {
      hits: hits, more: false, startIndex: startIndex, startOffset: startOffset,
      nextIndex: -1, nextOffset: 0
    };
  }

  private findLoaded(snapshot: HubSnapshot, query: string, generation: number): void {
    const sessionId: string = snapshot.selectedSessionId ?? '';
    const title: string | undefined = this.localTitle(snapshot);
    if (!this.currentConversation || !sessionId || sessionId !== this.selected || title === undefined) {
      this.phase = 'unlisted';
      return;
    }
    const scan: PageScan = this.scanPage(snapshot, sessionId, title, query,
      snapshot.trajectory.length - 1, 0, generation);
    this.hits = scan.hits;
    this.more = scan.more;
    this.pageStartIndex = scan.startIndex;
    this.pageStartOffset = scan.startOffset;
    this.nextIndex = scan.nextIndex;
    this.nextOffset = scan.nextOffset;
    this.pageStack = [];
    this.phase = scan.hits.length > 0 ? 'ready' : 'empty';
  }

  /** 上下翻页只在本机已加载正文中继续扫描，不向主机发起任何请求。 */
  private turnPage(delta: number): void {
    if (!this.localOnly || this.phase !== 'ready' || !this.mounted || !this.active || delta === 0) { return; }
    const snapshot: HubSnapshot | undefined = this.current(this.generation);
    if (!snapshot || !snapshot.connected) { return; }
    const query: string = this.query.trim();
    if (!query) { return; }
    const sessionId: string = snapshot.selectedSessionId ?? '';
    const title: string | undefined = this.localTitle(snapshot);
    if (!sessionId || sessionId !== this.selected || title === undefined) { return; }
    if (delta > 0) {
      if (!this.more || this.nextIndex < 0) { return; }
      this.pageStack.push({ index: this.pageStartIndex, offset: this.pageStartOffset });
      const nextGeneration: number = this.generation + 1;
      const scan: PageScan = this.scanPage(snapshot, sessionId, title, query,
        this.nextIndex, this.nextOffset, nextGeneration);
      if (scan.hits.length === 0) {
        this.pageStack.pop();
        return;
      }
      this.generation = nextGeneration;
      this.hits = scan.hits;
      this.more = scan.more;
      this.pageStartIndex = scan.startIndex;
      this.pageStartOffset = scan.startOffset;
      this.nextIndex = scan.nextIndex;
      this.nextOffset = scan.nextOffset;
      return;
    }
    if (this.pageStack.length === 0) { return; }
    const previous: SearchCursor | undefined = this.pageStack.pop();
    if (!previous) { return; }
    const prevGeneration: number = this.generation + 1;
    const scan: PageScan = this.scanPage(snapshot, sessionId, title, query,
      previous.index, previous.offset, prevGeneration);
    if (scan.hits.length === 0) {
      this.pageStack.push(previous);
      return;
    }
    this.generation = prevGeneration;
    this.hits = scan.hits;
    this.more = scan.more;
    this.pageStartIndex = scan.startIndex;
    this.pageStartOffset = scan.startOffset;
    this.nextIndex = scan.nextIndex;
    this.nextOffset = scan.nextOffset;
  }

  /** 主机未启用全文索引时只查询现有目录，不枚举会话历史。 */
  private findTitles(snapshot: HubSnapshot, query: string, generation: number): void {
    const hits = this.titleMatches(snapshot, query, generation);
    this.hits = hits;
    this.phase = hits.length > 0 ? 'ready' : 'unsupported';
  }

  private titleMatches(snapshot: HubSnapshot, query: string, generation: number): MessageHit[] {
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
      if (!maskedDisplay(sessionTitle(item)).toLowerCase().includes(key) && !maskedDisplay(label).toLowerCase().includes(key)
        && !item.id.toLowerCase().includes(key)) { continue; }
      if (hits.length === 20) {
        this.more = true;
        break;
      }
      hits.push({ id: item.id, title: maskedDisplay(sessionTitle(item)), snippet: maskedDisplay(label), generation: generation });
    }
    return hits;
  }

  private accept(result: RpcResult, snapshot: HubSnapshot, generation: number): void {
    const items: Object[] | undefined = getArray(result.value, 'items');
    const hasMore: boolean | undefined = getBoolean(result.value, 'hasMore');
    if (!items || hasMore === undefined || items.length > 20) {
      this.phase = 'failed';
      return;
    }
    const hits = this.titleMatches(snapshot, this.query.trim(), generation);
    const seen = new Set<string>();
    for (const row of items) {
      const id: string = getString(row, 'sessionId') ?? '';
      const snippet: string = getString(row, 'snippet') ?? '';
      if (!id || !snippet || snippet.length > 480) {
        this.phase = 'failed';
        return;
      }
      const item: SessionListItem | undefined = snapshot.sessions.find((entry: SessionListItem): boolean =>
        entry.id === id && searchableSession(entry));
      if (!item || item.blank || snapshot.archivedSessionIds.includes(id) !== this.archivedOnly || seen.has(id)) { continue; }
      seen.add(id);
      const local = hits.find((hit: MessageHit): boolean => hit.id === id);
      if (local) {
        local.snippet = maskedDisplay(snippet);
      } else if (hits.length < 20) {
        hits.push({ id: id, title: maskedDisplay(sessionTitle(item)), snippet: maskedDisplay(snippet), generation: generation });
      } else { this.more = true; }
    }
    this.hits = hits;
    this.more = this.more || hasMore;
    this.phase = hits.length > 0 ? 'ready' : items.length > 0 ? 'unlisted' : 'empty';
  }

  /** 定位前复查消息正文、遮蔽结果与命中偏移仍指向同一处，旧页代次直接失效。 */
  private hitStillValid(message: TrajectoryItem, hit: MessageHit): boolean {
    if (message.speaker !== hit.speaker || hit.offset === undefined) { return false; }
    const query: string = this.query.trim();
    if (!query) { return false; }
    const source: string = visibleMessage(message);
    const text: string = maskedDisplay(source);
    const offset: number = hit.offset;
    if (!Number.isInteger(offset) || offset < 0 || offset >= text.length) { return false; }
    const range: HitRange | undefined = nextMatch(text, literalQuery(query), offset);
    if (!range || range.start !== offset) { return false; }
    const part: SnippetResult = hitSnippet(text, range.start, range.end, source,
      message.speaker === Speaker.ASSISTANT);
    return part.snippet === hit.snippet && part.highlightStart === hit.highlightStart
      && part.highlightLength === hit.highlightLength;
  }

  private choose(hit: MessageHit): void {
    const latest: HubSnapshot | undefined = this.current(hit.generation);
    if (!latest || this.phase !== 'ready') { return; }
    if (this.localOnly) {
      if (!latest.connected) {
        this.invalidate();
        this.clearPages();
        this.hits = [];
        this.more = false;
        this.phase = 'offline';
        return;
      }
      const sessionId: string = latest.selectedSessionId ?? '';
      const title: string | undefined = this.localTitle(latest);
      if (!sessionId || this.selected !== hit.id || sessionId !== hit.id || title === undefined
        || hit.identity === undefined
        || hit.identity !== this.localIdentity(latest) + '\u0000' + title
        || hit.messageId === undefined) {
        if (title === undefined) {
          this.invalidate();
          this.clearPages();
          this.hits = [];
          this.more = false;
          this.phase = 'unlisted';
        } else {
          this.change(this.query, true);
        }
        return;
      }
      const messageId: string = hit.messageId;
      const message: TrajectoryItem | undefined = latest.trajectory.find((entry: TrajectoryItem): boolean =>
        entry.id === messageId);
      if (!this.currentConversation || !message || hit.offset === undefined || !this.hitStillValid(message, hit)) {
        this.change(this.query, true);
        return;
      }
      const offset: number = hit.offset;
      this.reset();
      this.onLocate(sessionId, messageId, offset);
      return;
    }
    const item: SessionListItem | undefined = latest.sessions.find((entry: SessionListItem): boolean =>
      entry.id === hit.id && searchableSession(entry));
    if (hit.messageId === undefined && latest.connected && item && !item.blank &&
      latest.archivedSessionIds.includes(item.id) === this.archivedOnly) {
      this.reset();
      this.onOpen(item);
    } else {
      this.invalidate();
      this.clearPages();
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

  private scopeSelected(scope: string): boolean {
    return this.plans ? scope === 'plan' : scope === (this.localOnly ? 'current' : 'all');
  }

  build() {
    Column({ space: 10 }) {
      if (this.currentConversation && this.page !== 'planDocument' && !this.historyStandalone()) {
        Row({ space: 5 }) {
          this.ScopeTab($r('app.string.mobile_message_search_current'), 'current', (): void => { this.setScope(true); })
          this.ScopeTab($r('app.string.mobile_plan_history_tab'), 'plan', (): void => { this.showPlans(); })
          this.ScopeTab($r('app.string.mobile_message_search_all'), 'all', (): void => { this.setScope(false); })
        }.width('100%')
      }
      if (this.plans && this.currentConversation) {
        MobilePlanHistory({
          owner: this.owner, active: this.active, page: $page, planTitle: $planTitle, planHeight: $planHeight,
          historyOnly: this.historyOnly,
          planStatus: this.planStatus,
          bodyFamily: this.bodyFamily, codeFamily: this.codeFamily, bodySize: this.bodySize, codeSize: this.codeSize
        })
      } else {
        this.SearchResults()
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding(this.page === 'planDocument' ? 0 : { left: 14, right: 14, top: 6, bottom: 16 })
  }

  @Builder
  ScopeTab(label: Resource, scope: string, action: () => void) {
    Button(label)
      .layoutWeight(1).height(36).fontSize(14)
      .fontColor(this.scopeSelected(scope) ? Light.ACCENT : Light.TEXT_SECONDARY)
      .backgroundColor(this.scopeSelected(scope) ? Light.ACCENT_SOFT : Color.Transparent)
      .onClick(action)
  }

  @Builder
  SearchResults() {
    Column({ space: 10 }) {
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
      if (this.localOnly && this.phase !== 'idle' && this.phase !== 'ready') {
        Text($r('app.string.mobile_message_search_local_scope')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      } else if (!this.localOnly && this.noIndex) {
        Text($r('app.string.mobile_message_search_fallback')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      }
      if (this.phase === 'ready') {
        if (this.more && !this.localOnly) {
          Text($r('app.string.mobile_message_search_more')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        }
        ForEach([this.hits[0]?.generation ?? 0], (page: number) => {
          List({ space: 4 }) {
            ForEach(this.hits, (hit: MessageHit, index: number) => {
              ListItem() {
                Column({ space: 3 }) {
                  if (hit.messageId !== undefined) {
                    if (index === 0 || this.hits[index - 1]?.messageId !== hit.messageId) {
                      Text(hit.speaker === Speaker.USER ? $r('app.string.mobile_message_search_question') :
                        $r('app.string.mobile_message_search_reply'))
                        .fontSize(12).fontColor(Light.TEXT_TERTIARY)
                    }
                  } else {
                    Text(hit.title).fontSize(14).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                  this.HitSnippet(hit)
                }
                .width('100%')
                .alignItems(HorizontalAlign.Start)
                .padding({ left: 11, right: 11, top: 9, bottom: 9 })
                .borderRadius(12)
                .backgroundColor(Light.SURFACE_ALT)
                .accessibilityGroup(true)
                .onClick((): void => { this.choose(hit); })
              }
            }, (hit: MessageHit): string =>
              hit.generation + '/' + (hit.messageId ?? hit.id) + '/' + (hit.offset ?? -1))
          }
          .width('100%')
          .layoutWeight(1)
          .scrollBar(BarState.Auto)
        }, (page: number): string => String(page))
        if (this.localOnly && (this.more || this.pageStack.length > 0)) {
          MobileSheetActions({ actionHeight: 40 }) {
            Row({ space: 10 }) {
              Button($r('app.string.mobile_message_search_prev_page'))
                .height(40).layoutWeight(1).fontSize(14).fontColor(neutralText())
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .focusOnTouch(false).enabled(this.pageStack.length > 0)
                .opacity(this.pageStack.length > 0 ? 1 : 0.4)
                .onClick((): void => { this.turnPage(-1); })
              Text($r('app.string.mobile_message_search_range', this.pageStack.length * 20 + 1,
                this.pageStack.length * 20 + this.hits.length))
                .fontSize(13).fontColor(Light.TEXT_SECONDARY)
              Button($r('app.string.mobile_message_search_next_page'))
                .height(40).layoutWeight(1).fontSize(14).fontColor(neutralText())
                .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
                .systemMaterial(actionButtonMaterial(neutralTint()))
                .focusOnTouch(false).enabled(this.more).opacity(this.more ? 1 : 0.4)
                .onClick((): void => { this.turnPage(1); })
            }.width('100%')
          }
        }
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
  }

  @Builder
  HitSnippet(hit: MessageHit) {
    if (hit.highlightStart !== undefined && hit.highlightLength !== undefined
      && hit.highlightStart >= 0 && hit.highlightLength > 0
      && hit.highlightStart + hit.highlightLength <= hit.snippet.length) {
      Text() {
        Span(hit.snippet.substring(0, hit.highlightStart))
        Span(hit.snippet.substring(hit.highlightStart, hit.highlightStart + hit.highlightLength))
          .fontColor(Light.ACCENT).fontWeight(FontWeight.Bold)
          .textBackgroundStyle({ color: Light.ACCENT_SOFT, radius: 4 })
        Span(hit.snippet.substring(hit.highlightStart + hit.highlightLength))
      }
      .fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY).width('100%')
    } else {
      Text(hit.snippet).fontSize(14).lineHeight(21).fontColor(Light.TEXT_SECONDARY).width('100%')
    }
  }
}
