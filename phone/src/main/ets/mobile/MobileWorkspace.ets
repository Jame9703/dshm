/** 工作区浏览器仅在用户打开浮窗时挂载。使用独立数据源，避免流式回复触发目录更新。 */
import { taskpool, util } from '@kit.ArkTS';
import { webview } from '@kit.ArkWeb';
import { staticHtmlDocument } from './MobileStaticHtml';
import { findFileMatches, matchingLines, searchPatternLinesResult } from './MobileTextSearch';
import type { FileMatch } from './MobileTextSearch';
import { MobileSheetActions } from './MobileSheetActions';
import { fileArtwork } from './MobileFileArtwork';
import { MobileTablePreview } from './MobileTablePreview';
import { MobileOfficePreview } from './MobileOfficePreview';
import { MobileSearchRules } from './MobileSearchRules';
import { defaultSearchOptions, readSearchOptions, writeSearchOptions, searchMetadataPath } from './MobileSearchOptions';
import type { SearchOptions, SearchRule } from './MobileSearchOptions';
import { MobilePdfPreview, canShowPdf } from './MobilePdfPreview';
import { MobileHistoryImage } from './MobileHistoryImage';
import { FrameCallback, curves } from '@kit.ArkUI';
import { formatBytes, NodeKind, PreviewKind } from 'appstate';
import type { FileNode, FilePreview, WorkspaceSearchPage } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import type { MobileFileLink } from './MobileFileLink';
import type { PictureLoad } from './MobileReplyPicture';
import { copyMobileText, MarkdownView } from './MarkdownView';
import { RowListDataSource, readAnchorInset, applyAnchorInset } from './MobileModels';
import type { FileTreeRow, MobileReadAnchor } from './MobileModels';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

function flattenVisible(nodes: FileNode[], depth: number, result: FileTreeRow[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const node: FileNode = nodes[i];
    result.push({ node: node, depth: depth });
    if (node.kind === NodeKind.DIRECTORY && node.loaded && node.children.length > 0) {
      flattenVisible(node.children, depth + 1, result);
    }
  }
}

function hiddenEntry(path: string): boolean {
  return path.startsWith('.') || path.includes('/.');
}

function visibleFiles(rows: FileTreeRow[], query: string, exclusions: string[] = [], hidden: boolean = true,
  focus: string = ''): FileTreeRow[] {
  const key: string = query.trim().toLowerCase();
  if (!key) {
    // A message can explicitly reveal a hidden file without exposing its siblings.
    if (hidden) { return rows; }
    return rows.filter((row: FileTreeRow): boolean => !hiddenEntry(row.node.path) ||
      row.node.path === focus || focus.startsWith(row.node.path + '/'));
  }
  // 主机搜索失败时也要尊重用户排除项。仅过滤已展开的树，不扫描磁盘。
  const ignored = new Set<string>(exclusions);
  return rows.filter((row: FileTreeRow): boolean => {
    const path = row.node.path;
    if (!path.toLowerCase().includes(key)) { return false; }
    let prefix = '';
    for (const segment of path.split('/')) {
      prefix = prefix ? prefix + '/' + segment : segment;
      if ((!hidden && segment.startsWith('.')) || ignored.has(segment) || ignored.has(prefix) ||
        searchMetadataPath(segment)) { return false; }
    }
    return true;
  });
}

const SEARCH_DEBOUNCE_MS: number = 240;

/** 行号来自服务器，保留空行和压入换行符以前的空格。 */
function fileLines(text: string): string[] {
  if (!text) {
    return [];
  }
  const rows: string[] = text.split(/\r?\n/);
  if (rows[rows.length - 1] === '') {
    rows.pop();
  }
  return rows;
}

function patternUnsupported(term: string): boolean {
  return /\\[1-9]|\\k<|\(\?<?[=!]/.test(term);
}

function parsePatternMatches(text: string): FileMatch[] | undefined {
  if (!text) return undefined;
  try {
    const hits: FileMatch[] = JSON.parse(text);
    return Array.isArray(hits) ? hits : undefined;
  } catch (_err) {
    return undefined;
  }
}

/** 行正则任务的结构化结果：失败分类（unsupported/invalid/complex/cancelled）与截断标记。 */
interface PatternResult {
  ok: boolean;
  reason: string;
  limited: boolean;
  matches: FileMatch[];
}

function parsePatternResult(text: string): PatternResult | undefined {
  if (!text) return undefined;
  try {
    const value: PatternResult = JSON.parse(text);
    if (!value || typeof value.ok !== 'boolean' || typeof value.reason !== 'string' ||
      typeof value.limited !== 'boolean' || !Array.isArray(value.matches)) return undefined;
    return value;
  } catch (_err) {
    return undefined;
  }
}

const FIND_MATCH_LIMIT: number = 2000;

/**
 * 与 Web FileNavigator.emptyHint 同口径：按隐藏项、用户排除、Git 忽略三个过滤是否生效，
 * 给出无结果时的原因分类（'' 表示三者均未生效，无需解释）。
 */
function searchEmptyHintKind(hiddenLeftOut: boolean, excluded: boolean, ignored: boolean): string {
  if (hiddenLeftOut && excluded) { return ignored ? 'all' : 'both'; }
  if (hiddenLeftOut) { return ignored ? 'hiddenIgnored' : 'hidden'; }
  if (excluded) { return ignored ? 'excludedIgnored' : 'excluded'; }
  return ignored ? 'ignored' : '';
}

@Component
export struct MobileWorkspaceBrowser {
  @Prop @Watch('onListing') revision: number = 0;
  @Prop @Watch('onFocusPath') focusPath: string = '';
  @Prop @Watch('onOwner') owner: string = '';
  @Prop @Watch('onOwner') searchScope: string = '';
  @Prop rulesOpen: boolean = false;
  onRules: () => void = (): void => {};
  @State private rules: SearchRule[] = [];
  private saveVersion: number = 0;
  @Prop focusLine: number = 0;
  @Prop loading: boolean = false;
  @Prop error: string = '';
  @Prop truncated: boolean = false;
  getRoots: () => FileNode[] = (): FileNode[] => [];
  onChoose: (file: FileNode) => void = (_node: FileNode): void => {};
  onSearch: (query: string, includeHidden: boolean, respectGitignore: boolean, paths: string[]) => Promise<WorkspaceSearchPage | undefined> =
    async (_query: string, _includeHidden: boolean, _respectGitignore: boolean, _paths: string[]): Promise<WorkspaceSearchPage | undefined> => undefined;
  onSearchChoose: (node: FileNode) => Promise<boolean> =
    async (_node: FileNode): Promise<boolean> => false;
  onRefresh: () => void = (): void => {};

  @State private filter: string = '';
  @State private shown: number = 0;
  @State private includeHidden: boolean = false;
  @State private hiddenInTree: boolean = false;
  @State private respectGitignore: boolean = true;
  @State private searching: boolean = false;
  @State private searchFailed: boolean = false;
  @State private resultMode: boolean = false;
  @State private resultTruncated: boolean = false;
  @State private resultIncomplete: boolean = false;
  @State private locateFailed: boolean = false;
  @State private choosing: boolean = false;
  private controller: Scroller = new Scroller();
  private rows: RowListDataSource<FileTreeRow> = new RowListDataSource<FileTreeRow>();
  private all: FileTreeRow[] = [];
  private results: FileNode[] = [];
  private focused: string = '';
  private queryTimer: number = -1;
  private searchEpoch: number = 0;
  private live: boolean = false;
  private previewSearch: boolean = false;

  aboutToAppear(): void {
    this.live = true;
    this.restoreOptions();
    this.onListing();
  }

  aboutToDisappear(): void {
    this.live = false;
    this.clearSearch(true);
  }

  private cancelSearch(): void {
    if (this.queryTimer >= 0) {
      clearTimeout(this.queryTimer);
      this.queryTimer = -1;
    }
  }

  private clearSearch(clearQuery: boolean): void {
    this.cancelSearch();
    this.searchEpoch++;
    this.searching = false;
    this.searchFailed = false;
    this.resultMode = false;
    this.resultTruncated = false;
    this.resultIncomplete = false;
    this.locateFailed = false;
    this.choosing = false;
    this.results = [];
    this.focused = '';
    this.previewSearch = false;
    if (clearQuery) {
      this.filter = '';
    }
  }

  private onOwner(): void {
    this.restoreOptions();
    this.clearSearch(true);
    this.reloadTree(true);
  }

  private restoreOptions(): void {
    this.saveVersion++;
    const context = this.searchScope ? this.getUIContext().getHostContext() : undefined;
    const options = context ? readSearchOptions(context, this.searchScope) : defaultSearchOptions();
    this.includeHidden = options.showHidden;
    this.respectGitignore = options.respectGitignore;
    this.rules = options.rules;
  }

  private saveOptions(): void {
    const context = this.searchScope ? this.getUIContext().getHostContext() : undefined;
    if (!context || !this.live) { return; }
    const version = ++this.saveVersion;
    const options: SearchOptions = {
      showHidden: this.includeHidden, respectGitignore: this.respectGitignore, rules: this.rules.slice()
    };
    writeSearchOptions(context, this.searchScope, options).then((ok: boolean): void => {
      if (!ok && this.live && version === this.saveVersion) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_workspace_rules_unsaved') });
      }
    }).catch((_err: Object) => {});
  }

  private enabledPaths(): string[] {
    return this.rules.filter((rule: SearchRule): boolean => rule.enabled)
      .map((rule: SearchRule): string => rule.path);
  }

  private rulesHandler(): (rules: SearchRule[]) => void {
    const owner = this.owner;
    const scope = this.searchScope;
    return (rules: SearchRule[]): void => {
      if (!this.live || !this.rulesOpen || owner !== this.owner || scope !== this.searchScope) { return; }
      this.rules = rules;
      this.saveOptions();
      if (this.filter.trim()) { this.startSearch(SEARCH_DEBOUNCE_MS); }
    };
  }

  private onListing(): void {
    this.all = [];
    flattenVisible(this.getRoots(), 0, this.all);
    if (this.resultMode && this.filter.trim().length > 0) {
      this.applyResults(false);
    } else {
      this.applyTree(false);
    }
  }

  private onFocusPath(): void {
    if (this.previewSearch && this.resultMode) {
      return;
    }
    this.clearSearch(true);
    this.reloadTree(true);
  }

  private reloadTree(reset: boolean): void {
    this.all = [];
    flattenVisible(this.getRoots(), 0, this.all);
    this.applyTree(reset);
  }

  private onFilterChange(text: string): void {
    if (this.choosing) { return; }
    this.filter = text;
    this.startSearch(SEARCH_DEBOUNCE_MS);
  }

  private startSearch(delay: number): void {
    this.clearSearch(false);
    const query: string = this.filter.trim();
    if (!query) {
      this.applyTree(false);
      return;
    }
    this.searching = true;
    this.applyTree(false);
    const epoch: number = this.searchEpoch;
    const owner: string = this.owner;
    if (delay <= 0) {
      this.requestSearch(query, epoch, owner);
      return;
    }
    this.queryTimer = setTimeout((): void => {
      this.queryTimer = -1;
      this.requestSearch(query, epoch, owner);
    }, delay);
  }

  private requestSearch(query: string, epoch: number, owner: string): void {
    if (!this.live || epoch !== this.searchEpoch || owner !== this.owner) {
      return;
    }
    try {
      this.onSearch(query, this.includeHidden, this.respectGitignore, this.enabledPaths()).then(
        (page: WorkspaceSearchPage | undefined): void => {
          this.acceptWorkspaceSearch(query, epoch, owner, page);
        }).catch((_err: Object): void => {
          this.acceptWorkspaceSearch(query, epoch, owner, undefined);
        });
    } catch (_err) {
      this.acceptWorkspaceSearch(query, epoch, owner, undefined);
    }
  }

  private acceptWorkspaceSearch(query: string, epoch: number, owner: string,
    page: WorkspaceSearchPage | undefined): void {
    if (!this.live || epoch !== this.searchEpoch || owner !== this.owner ||
      query !== this.filter.trim()) {
      return;
    }
    this.searching = false;
    if (page === undefined) {
      this.searchFailed = true;
      this.resultMode = false;
      this.resultTruncated = false;
      this.resultIncomplete = false;
      this.results = [];
      this.applyTree(false);
      return;
    }
    this.searchFailed = false;
    this.resultTruncated = page.truncated;
    this.resultIncomplete = page.incomplete;
    this.results = page.matches;
    this.resultMode = true;
    this.applyResults(true);
  }

  private applyTree(reset: boolean): void {
    const items: FileTreeRow[] = this.searching ? [] : visibleFiles(this.all, this.filter, this.enabledPaths(), this.includeHidden, this.focusPath);
    if (!this.filter.trim()) {
      this.hiddenInTree = this.includeHidden ? this.all.some((row: FileTreeRow): boolean => hiddenEntry(row.node.path)) :
        items.length < this.all.length;
    }
    this.rows.setData(items);
    this.shown = items.length;
    if (items.length === 0) {
      return;
    }
    if (this.focusPath && this.focused !== this.focusPath) {
      const target: number = items.findIndex((row: FileTreeRow): boolean => row.node.path === this.focusPath);
      if (target >= 0) {
        this.focused = this.focusPath;
        this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
          if (this.rows.getData(target)?.node.path === this.focusPath) {
            this.controller.scrollToIndex(target, false, ScrollAlign.CENTER);
          }
        }));
        return;
      }
    }
    if (reset) {
      this.controller.scrollToIndex(0, false, ScrollAlign.START);
    }
  }

  private applyResults(reset: boolean): void {
    const items: FileTreeRow[] = [];
    for (let i = 0; i < this.results.length; i++) {
      items.push({ node: this.results[i], depth: 1 });
    }
    this.rows.setData(items);
    this.shown = items.length;
    if (items.length === 0 || !reset) {
      return;
    }
    const first: string = items[0].node.path;
    this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
      if (this.rows.getData(0)?.node.path === first) {
        this.controller.scrollToIndex(0, false, ScrollAlign.START);
      }
    }));
  }

  private toggleHidden(): void {
    this.includeHidden = !this.includeHidden;
    this.saveOptions();
    if (this.filter.trim().length > 0) {
      this.startSearch(0);
    } else {
      this.applyTree(false);
    }
  }

  private toggleGitignore(): void {
    this.respectGitignore = !this.respectGitignore;
    this.saveOptions();
    if (this.filter.trim().length > 0) {
      this.startSearch(0);
    }
  }

  /** 仅按文件名/路径搜索无结果时，解释哪些过滤条件生效；未生效时返回空串。 */
  private emptyHintKind(): string {
    return searchEmptyHintKind(!this.includeHidden, this.enabledPaths().length > 0, this.respectGitignore);
  }

  private emptyHintText(): Resource {
    const kind: string = this.emptyHintKind();
    if (kind === 'hidden') { return $r('app.string.mobile_files_empty_hidden'); }
    if (kind === 'excluded') { return $r('app.string.mobile_files_empty_excluded'); }
    if (kind === 'both') { return $r('app.string.mobile_files_empty_both'); }
    if (kind === 'ignored') { return $r('app.string.mobile_files_empty_ignored'); }
    if (kind === 'hiddenIgnored') { return $r('app.string.mobile_files_empty_hidden_ignored'); }
    if (kind === 'excludedIgnored') { return $r('app.string.mobile_files_empty_excluded_ignored'); }
    if (kind === 'all') { return $r('app.string.mobile_files_empty_all'); }
    return $r('app.string.mobile_files_search_empty');
  }

  private refresh(): void {
    this.onRefresh();
    if (this.filter.trim().length > 0) {
      this.startSearch(0);
    }
  }

  private chooseRow(row: FileTreeRow): void {
    if (this.resultMode) {
      this.chooseResult(row.node);
      return;
    }
    this.onChoose(row.node);
  }

  private chooseResult(node: FileNode): void {
    if (this.choosing || !this.live || !this.results.includes(node)) { return; }
    this.choosing = true;
    this.locateFailed = false;
    const epoch: number = this.searchEpoch;
    const owner: string = this.owner;
    const directory: boolean = node.kind === NodeKind.DIRECTORY;
    if (!directory) {
      this.previewSearch = true;
    }
    try {
      this.onSearchChoose(node).then((ok: boolean): void => {
        this.finishChoose(directory, epoch, owner, ok);
      }).catch((_err: Object): void => {
        this.finishChoose(directory, epoch, owner, false);
      });
    } catch (_err) {
      this.finishChoose(directory, epoch, owner, false);
    }
  }

  private finishChoose(directory: boolean, epoch: number, owner: string, ok: boolean): void {
    if (!this.live || owner !== this.owner || epoch !== this.searchEpoch) {
      return;
    }
    this.choosing = false;
    if (!ok) {
      this.locateFailed = true;
      return;
    }
    if (!directory) {
      return;
    }
    this.clearSearch(true);
    this.reloadTree(true);
  }

  private fileHit(name: string): number {
    const key = this.filter.trim().toLowerCase();
    if (!key) { return -1; }
    const lower = name.toLowerCase();
    return lower.length === name.length ? lower.indexOf(key) : -1;
  }

  private fileParent(path: string): string {
    const end = path.lastIndexOf('/');
    return end > 0 ? path.slice(0, end) : '';
  }

  @Builder
  FileName(row: FileTreeRow, start: number, length: number) {
    Text() {
      if (start >= 0) {
        Span(row.node.name.slice(0, start))
        Span(row.node.name.slice(start, start + length))
          .fontColor(Light.ACCENT).fontWeight(FontWeight.Bold)
          .textBackgroundStyle({ color: Light.ACCENT_SOFT, radius: 4 })
        Span(row.node.name.slice(start + length))
      } else {
        Span(row.node.name)
      }
    }
    .fontSize(14)
    .fontWeight(this.focusPath === row.node.path ? FontWeight.Medium : FontWeight.Regular)
    .fontColor(this.focusPath === row.node.path ? Light.ACCENT : Light.TEXT)
    .maxLines(2)
    .textOverflow({ overflow: TextOverflow.Ellipsis })
  }

  @Builder
  FileRow(row: FileTreeRow) {
    Row({ space: 10 }) {
      if (row.node.kind === NodeKind.DIRECTORY) {
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(11)
          .fontColor([Light.TEXT_TERTIARY])
          .rotate({ angle: this.resultMode ? 0 : (row.node.loaded ? 90 : 0) })
          .animation({ duration: 160, curve: Curve.EaseOut })
      } else {
        Blank().width(11)
      }
      Image(fileArtwork(row.node.name, row.node.kind === NodeKind.DIRECTORY)).width(21).height(21)
      Column({ space: 2 }) {
        this.FileName(row, this.fileHit(row.node.name), this.filter.trim().toLowerCase().length)
        if ((this.filter || this.resultMode) && this.fileParent(row.node.path)) {
          Text(this.fileParent(row.node.path))
            .fontSize(11)
            .fontColor(Light.TEXT_TERTIARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (row.node.path === this.focusPath && row.node.kind === NodeKind.FILE) {
        Text(this.focusLine > 0 ? $r('app.string.mobile_files_at_line', this.focusLine) : $r('app.string.mobile_files_read'))
          .fontSize(12)
          .fontColor(Light.ACCENT)
      } else if (row.node.deliverable) {
        Text($r('app.string.mobile_files_result'))
          .fontSize(12)
          .fontColor(Light.SUCCESS)
      } else if (row.node.size > 0 && row.node.kind === NodeKind.FILE) {
        Text(formatBytes(row.node.size))
          .fontSize(11)
          .fontColor(Light.TEXT_TERTIARY)
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 46 })
    .padding({ left: (this.filter ? 0 : Math.min(row.depth, 6) * 12) + 10, right: 12, top: 7, bottom: 7 })
    .borderRadius(14)
    .backgroundColor(this.focusPath === row.node.path ? Light.ACCENT_SOFT : Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .onClick((): void => { this.chooseRow(row); })
  }

  @Builder
  SearchBody() {
    Column({ space: 9 }) {
      Row({ space: 10 }) {
        TextInput({ text: this.filter, placeholder: $r('app.string.mobile_files_search_placeholder') })
          .height(42)
          .layoutWeight(1)
          .backgroundColor(Light.PRESS_BG)
          .fontColor(Light.TEXT)
          .placeholderColor(Light.TEXT_TERTIARY)
          .fontSize(14)
          .maxLength(160)
          .enabled(!this.choosing)
          .onChange((text: string): void => {
            this.onFilterChange(text);
          })
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_clockwise')).fontSize(18).fontColor([Light.TEXT_SECONDARY])
        }.width(38).height(42).backgroundColor(Color.Transparent).focusOnTouch(false)
        .accessibilityText($r('app.string.mobile_files_refresh'))
        .enabled(!this.loading && !this.choosing)
        .onClick((): void => { this.refresh(); })
        Button($r('app.string.mobile_workspace_rules'))
          .height(42)
          .padding({ left: 6, right: 6 })
          .fontSize(14)
          .backgroundColor(Color.Transparent)
          .fontColor(Light.ACCENT)
          .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
          .enabled(!this.choosing)
          .onClick((): void => { this.onRules(); })
      }
      .width('100%')
      if (this.filter.trim().length > 0 || this.hiddenInTree) {
        Row({ space: 8 }) {
          Button($r('app.string.mobile_files_search_hidden'))
            .height(30)
            .fontSize(12)
            .padding({ left: 12, right: 12 })
            .fontColor(this.includeHidden ? Light.ACCENT : Light.TEXT_SECONDARY)
            .backgroundColor(this.includeHidden ? Light.ACCENT_SOFT : Light.PRESS_BG)
            .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
            .focusOnTouch(false)
            .accessibilityChecked(this.includeHidden)
            .onClick((): void => { this.toggleHidden(); })
          if (this.filter.trim()) {
            Button($r('app.string.mobile_files_search_gitignore'))
              .height(30)
              .fontSize(12)
              .padding({ left: 12, right: 12 })
              .fontColor(this.respectGitignore ? Light.ACCENT : Light.TEXT_SECONDARY)
              .backgroundColor(this.respectGitignore ? Light.ACCENT_SOFT : Light.PRESS_BG)
              .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
              .focusOnTouch(false)
              .accessibilityChecked(this.respectGitignore)
              .onClick((): void => { this.toggleGitignore(); })
          }
          if (this.resultMode) {
            Text($r('app.string.mobile_files_search_count', this.shown))
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
              .maxLines(1)
              .layoutWeight(1)
              .textAlign(TextAlign.End)
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
        .enabled(!this.choosing)
      }
      if (this.error || (this.truncated && !this.resultMode)) {
        Text(this.error || $r('app.string.mobile_files_truncated'))
          .width('100%')
          .fontSize(13)
          .fontColor(this.error ? Light.DANGER : Light.WARNING)
      }
      if (this.searchFailed) {
        Text($r('app.string.mobile_files_search_failed'))
          .width('100%')
          .fontSize(13)
          .fontColor(Light.WARNING)
      }
      if (this.locateFailed && !this.error) {
        Text($r('app.string.mobile_files_search_choose_failed'))
          .width('100%')
          .fontSize(13)
          .fontColor(Light.WARNING)
      }
      if (this.resultTruncated) {
        Text($r('app.string.mobile_files_search_truncated'))
          .width('100%')
          .fontSize(13)
          .fontColor(Light.WARNING)
      }
      if (this.resultIncomplete) {
        Text($r('app.string.mobile_files_search_incomplete'))
          .width('100%')
          .fontSize(13)
          .fontColor(Light.WARNING)
      }
      if (this.focusPath && !this.error && this.filter.trim().length === 0) {
        Text($r('app.string.mobile_files_confirm', this.focusPath))
          .fontSize(13)
          .lineHeight(19)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
          .maxLines(3)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .copyOption(CopyOptions.LocalDevice)
      }
      if (this.loading || this.searching || this.choosing) {
        LoadingProgress().width(22).height(22).color(Light.ACCENT)
      }
      if (this.shown > 0) {
        List({ space: 2, scroller: this.controller }) {
          LazyForEach(this.rows, (row: FileTreeRow) => {
            ListItem() {
              this.FileRow(row)
            }
          }, (row: FileTreeRow): string => JSON.stringify([row.node.path, row.node.kind, row.node.loaded,
            row.node.size, row.node.deliverable, row.depth, this.filter.trim(), this.resultMode]))
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Auto)
        .cachedCount(3)
      } else if (!this.loading && !this.searching && !this.error) {
        if (this.filter.trim().length > 0) {
          Column({ space: 10 }) {
            Text(this.resultMode && !this.searchFailed ? this.emptyHintText() : $r('app.string.mobile_files_search_empty'))
              .fontSize(14)
              .lineHeight(20)
              .fontColor(Light.TEXT_SECONDARY)
              .textAlign(TextAlign.Center)
            if (this.resultMode && !this.searchFailed && this.emptyHintKind()) {
              Row({ space: 8 }) {
                if (!this.includeHidden) {
                  Button($r('app.string.mobile_files_search_include_hidden'))
                    .height(30)
                    .fontSize(12)
                    .padding({ left: 12, right: 12 })
                    .fontColor(Light.ACCENT)
                    .backgroundColor(Light.ACCENT_SOFT)
                    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
                    .focusOnTouch(false)
                    .onClick((): void => { this.toggleHidden(); })
                }
                if (this.respectGitignore) {
                  Button($r('app.string.mobile_files_search_show_ignored'))
                    .height(30)
                    .fontSize(12)
                    .padding({ left: 12, right: 12 })
                    .fontColor(Light.ACCENT)
                    .backgroundColor(Light.ACCENT_SOFT)
                    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
                    .focusOnTouch(false)
                    .onClick((): void => { this.toggleGitignore(); })
                }
                if (this.enabledPaths().length > 0) {
                  Button($r('app.string.mobile_files_search_edit_excluded'))
                    .height(30)
                    .fontSize(12)
                    .padding({ left: 12, right: 12 })
                    .fontColor(Light.ACCENT)
                    .backgroundColor(Light.ACCENT_SOFT)
                    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
                    .focusOnTouch(false)
                    .onClick((): void => { this.onRules(); })
                }
              }
            }
            Text($r('app.string.mobile_files_search_name_only'))
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
              .textAlign(TextAlign.Center)
          }
          .width('100%')
          .layoutWeight(1)
          .justifyContent(FlexAlign.Center)
          .padding({ left: 12, right: 12 })
        } else {
          Text(this.hiddenInTree && !this.includeHidden ? $r('app.string.mobile_files_only_hidden') : $r('app.string.mobile_files_empty'))
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
            .layoutWeight(1)
        }
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, bottom: 16 })
  }

  build() {
    Stack() {
      Column() { this.SearchBody() }
        .width('100%').height('100%')
        .opacity(this.rulesOpen ? 0 : 1)
        .translate({ x: this.rulesOpen ? '-24%' : '0%' })
        .animation({ duration: 320, curve: curves.springMotion(0.34, 0.86) })
        .hitTestBehavior(this.rulesOpen ? HitTestMode.None : HitTestMode.Default)
        .enabled(!this.rulesOpen)
      if (this.rulesOpen) {
        MobileSearchRules({ rules: this.rules, onChange: this.rulesHandler() })
          .width('100%').height('100%')
          .transition(TransitionEffect.translate({ x: '100%' }).combine(TransitionEffect.OPACITY)
            .animation({ duration: 320, curve: curves.springMotion(0.34, 0.86) }))
      }
    }.width('100%').height('100%').clip(true)
  }
}

class FileFocusCallback extends FrameCallback {
  private action: () => void;
  constructor(action: () => void) {
    super();
    this.action = action;
  }

  onFrame(_frameTimeInNano: number): void {
    this.action();
  }
}

/** 文档和代码共用有界分页，只有完整 Markdown 或静态 HTML 页才允许切换为排版视图。 */
interface MatchSpan {
  start: number;
  end: number;
  kind: number;
}

@Component
export struct MobileFileReader {
  @Prop @Watch('onPage') page: FilePreview;
  @Prop sent: boolean = false;
  @Prop workspace: string = '';
  loadPicture?: PictureLoad;
  onFileLink: (target: MobileFileLink) => void = (_target: MobileFileLink): void => {};
  @Prop pdfOwner: string = '';
  @Prop searchOnly: boolean = false;
  @Prop terminalSearch: boolean = false;
  @Prop terminalNewer: boolean = false;
  @Prop @Watch('onToolsPage') toolsOpen: boolean = false;
  onToolsHeight?: (height: number) => void;
  onTools: (open: boolean) => void = (_open: boolean): void => {};
  onCloseSearch: () => void = (): void => {};
  onRefreshTerminal: () => void = (): void => {};
  @Prop markdownStartY: number = 0;
  bindMarkdownOffset?: (read: () => number) => void;
  @Prop readOnly: boolean = false;
  @Prop referenceOnly: boolean = false;
  @Prop loading: boolean = false;
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  bindDocument: () => ((path: string, text: string) => boolean) =
    (): ((path: string, text: string) => boolean) => (_path: string, _text: string): boolean => false;
  readDocument: (path: string) => Promise<Uint8Array | undefined> = async (_path: string): Promise<Uint8Array | undefined> => undefined;
  readAnchor?: MobileReadAnchor;
  private currentAnchor?: () => MobileReadAnchor | undefined;
  onReloadFile?: (anchor?: MobileReadAnchor) => void;
  watchFile?: (changed: () => void) => (() => void) | undefined;
  onAutoRefresh?: (enabled: boolean) => void;
  @Prop @Watch('syncFileWatch') autoRefresh: boolean = false;
  @Prop @Watch('syncFileWatch') monitorVisible: boolean = false;
  private stopFileWatch?: () => void;
  private watchEpoch: number = 0;
  private reloadTimer: number = -1;
  private readerBusy?: () => boolean;
  onSaveFile: () => void = (): void => {};
  onShareFile?: () => void;
  onPreviewOriginal?: () => void;
  onOpenWith?: () => void;
  onLocateFile?: () => void;
  @State private imageFailed: boolean = false;
  @State private pdfControlsPath: string = '';
  @State private officeFindPath: string = '';
  @Prop @Watch('picturePageChanged') picturePage: string = '';
  onPicturePage?: (page: string) => void;
  @Prop allowDraftOcr: boolean = false;
  @State private illustration: string = '';
  private insertIllustrationText?: (text: string) => boolean;
  @State private materialSupported: boolean = false;
  onAttachFile: () => void = (): void => {};
  @Prop attaching: boolean = false;
  @Prop imageOcrOpen: boolean = false;
  onImageOcrChange: (open: boolean) => void = (_open: boolean): void => {};
  onWorkspaceImageShare?: (text: string) => Promise<boolean>;
  onWorkspaceImageAction: (action: string) => void = (_action: string): void => {};
  @Prop canEditOffice: boolean = false;
  onEditOffice: (path: string) => void = (_path: string): void => {};
  onPageRequest: (line: number) => void = (_line: number): void => {};
  @State private table: boolean = false;
  private rawTablePath: string = '';
  private rawMarkdownPath: string = '';
  @State private htmlBody: string = '';
  private htmlRevision: number = 0;
  @State private markdown: boolean = false;
  @State private lineCount: number = 0;
  private lines: string[] = [];
  @Prop fullSearchAvailable: boolean = false;
  readMatchLines: (matches: FileMatch[]) => Promise<string> = async (_matches: FileMatch[]): Promise<string> => '';
  @State private copyingMatches: boolean = false;
  private copyTicket: number = 0;
  onQuoteMatches?: (page: FilePreview, text: string) => void;
  findAll: (term: string, matchCase: boolean, whole: boolean, pattern?: boolean) => Promise<FileMatch[] | undefined> =
    async (_term: string, _matchCase: boolean, _whole: boolean, _pattern?: boolean): Promise<FileMatch[] | undefined> => undefined;
  cancelAll: () => void = (): void => {};
  revealMatch: (row: number) => boolean = (_row: number): boolean => false;
  @State private fullSearch: boolean = true;
  @State private searching: boolean = false;
  @State private findFailed: boolean = false;
  @State private findReason: string = '';
  @State private findLimited: boolean = false;
  @State private finding: boolean = false;
  @State private findTerm: string = '';
  @State private matchCase: boolean = false;
  @State private wholeWord: boolean = false;
  @State private pattern: boolean = false;
  @State private matchIndex: number = -1;
  @State private matchRow: number = -1;
  @State private matches: FileMatch[] = [];
  private findTimer: number = -1;
  private findEpoch: number = 0;
  private findTask?: taskpool.Task;
  private findPath: string = '';
  private findText: string = '';
  private findWasMarkdown: boolean = false;
  private rows: RowListDataSource<string> = new RowListDataSource<string>();
  private controller: Scroller = new Scroller();
  @State private wrapLines: boolean = true;
  @State private lineOffset: number = 0;
  private lineOrigin: number = 0;
  private restoreLineX: number = 0;
  private lineExtent: number = 0;
  private lineViewport: number = 0;
  private firstVisibleLine: number = 0;
  private lastTextPage?: FilePreview;
  private restoreTextLine: number = -1;
  private markdownScroller: Scroller = new Scroller();
  private markdownScrollLive: boolean = false;
  private markdownStartConsumed: boolean = false;
  private live: boolean = false;

  aboutToAppear(): void {
    this.live = true;
    if (this.readAnchor?.wrap !== undefined) {
      this.wrapLines = this.readAnchor.wrap;
      this.restoreTextLine = this.readAnchor.index;
      this.restoreLineX = this.wrapLines ? 0 : (this.readAnchor.textX ?? 0);
      if (this.spreadsheet()) { this.rawTablePath = this.page.path; }
    }
    if (this.bindMarkdownOffset) {
      this.bindMarkdownOffset((): number => this.readMarkdownOffset());
    }
    this.materialSupported = immersiveMaterialSupported();
    this.onPage();
    if (this.searchOnly) this.openFind();
  }

  aboutToDisappear(): void {
    this.live = false;
    this.stopMonitoring();
    this.markdownScrollLive = false;
    this.cancelFind();
  }

  private readMarkdownOffset(): number {
    if (!this.live || !this.markdownScrollLive) return 0;
    try {
      const offset: OffsetResult | undefined = this.markdownScroller.currentOffset();
      if (!offset) return 0;
      const y: number = offset.yOffset;
      return Number.isFinite(y) && y >= 0 ? y : 0;
    } catch (_err) {
      return 0;
    }
  }

  private markdownInitialY(): number {
    if (this.markdownStartConsumed) return 0;
    const y: number = this.markdownStartY;
    return Number.isFinite(y) && y > 0 ? y : 0;
  }

  private spreadsheet(): boolean {
    return !this.page.note && this.page.size > 0 && this.page.size <= 16777216 &&
      /\.(csv|tsv|xlsx?)$/i.test(this.page.name);
  }

  // The raw reader survives pagination. Bind only when this exact preview mounts,
  // keeping stale async completions tied to the old page and draft.
  private draftWriter(path: string): (text: string) => boolean {
    if (this.referenceOnly) return (_text: string): boolean => false;
    const write = this.bindDocument();
    return (text: string): boolean => write(path, text);
  }

  private picturePageChanged(): void {
    if (this.picturePage !== 'officePicture' && this.picturePage !== 'officeOcr') {
      this.illustration = '';
      this.insertIllustrationText = undefined;
    }
  }

  private openIllustration(path: string, source: string): void {
    if (!this.live || this.loading || this.attaching || !this.onPicturePage || this.picturePage ||
      this.referenceOnly || this.searchOnly || this.page.path !== path || !this.office() ||
      !/^data:image\/(png|jpeg);base64,/.test(source)) { return; }
    this.insertIllustrationText = this.draftWriter(path);
    this.illustration = source;
    this.onPicturePage('officePicture');
  }

  private showingIllustration(): boolean {
    return !!this.illustration && (this.picturePage === 'officePicture' || this.picturePage === 'officeOcr');
  }

  private office(): boolean {
    return !this.page.note && this.page.kind === PreviewKind.BINARY && /\.(docx?|pptx?)$/i.test(this.page.name);
  }

  private pdf(): boolean {
    return !this.page.note && this.page.kind === PreviewKind.BINARY &&
      this.page.name.toLowerCase().endsWith('.pdf') && canShowPdf();
  }

  private officeCopyName(name: string): boolean {
    return /\.(docx|pptx|xlsx)$/i.test(name);
  }

  private canEditOfficeCopy(): boolean {
    return this.canEditOffice && !this.sent && !this.referenceOnly && !this.loading && !this.page.note &&
      this.officeCopyName(this.page.name);
  }

  private requestEditOfficeCopy(path: string): void {
    if (!this.canEditOfficeCopy() || !path || path !== this.page.path) return;
    this.onEditOffice(path);
  }

  private canRender(): boolean {
    if (this.htmlBody) { return true; }
    return this.page.kind === PreviewKind.MARKDOWN && !this.page.truncated && (this.page.startLine ?? 1) === 1
      && this.page.text.length > 0 && this.page.text.length <= 48000;
  }

  private lineNumber(index: number): number {
    return index + (this.page.startLine ?? 1);
  }

  private onToolsPage(): void {
    if (this.toolsOpen && this.finding) this.closeFind();
  }

  private fileToolsEnabled(): boolean {
    return !this.searchOnly && !this.sent && !this.referenceOnly;
  }

  private embeddedImage(): boolean {
    return !this.sent && !this.searchOnly && !this.referenceOnly && !this.terminalSearch && this.page.kind === PreviewKind.IMAGE &&
      !!this.page.imageSource?.startsWith('data:image/') && !this.imageFailed && !this.page.note;
  }

  private stopMonitoring(): void {
    this.watchEpoch++;
    this.stopFileWatch?.();
    this.stopFileWatch = undefined;
    if (this.reloadTimer >= 0) { clearTimeout(this.reloadTimer); this.reloadTimer = -1; }
  }

  private syncFileWatch(): void {
    this.stopMonitoring();
    if (!this.live || !this.autoRefresh || !this.monitorVisible || !this.watchFile || this.page.note ||
      !this.fileToolsEnabled() || this.terminalSearch) { return; }
    const epoch = this.watchEpoch;
    this.stopFileWatch = this.watchFile((): void => { this.applyFileChange(epoch); });
  }

  private applyFileChange(epoch: number): void {
    if (!this.live || epoch !== this.watchEpoch || !this.monitorVisible || !this.autoRefresh) { return; }
    if (this.toolsOpen || this.picturePage === 'officePicture' || this.picturePage === 'officeOcr' ||
      this.loading || this.attaching || this.finding || this.copyingMatches ||
      this.imageOcrOpen || this.pdfControlsPath === this.page.path || this.officeFindPath === this.page.path ||
      this.readerBusy?.()) {
      this.reloadTimer = setTimeout((): void => { this.applyFileChange(epoch); }, 600);
      return;
    }
    this.reloadTimer = -1;
    this.onReloadFile?.(this.reloadAnchor());
  }

  private reloadAnchor(): MobileReadAnchor | undefined {
    if (!this.markdown && !this.table && !this.finding && this.lineCount > 0 && this.page.text) {
      return { index: this.lineNumber(this.firstVisibleLine), wrap: this.wrapLines,
        inset: readAnchorInset(this.controller, this.firstVisibleLine), textX: this.wrapLines ? 0 : this.lineOffset };
    }
    return this.currentAnchor?.();
  }

  private setLineWrap(enabled: boolean): void {
    if (!this.live || this.wrapLines === enabled || this.finding) { return; }
    const first = this.firstVisibleLine;
    const page = this.page;
    this.wrapLines = enabled;
    this.restoreLineX = 0;
    this.lineOffset = 0;
    this.lineExtent = 0;
    this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
      if (!this.live || this.page !== page || this.finding || this.markdown || this.table ||
        this.wrapLines !== enabled || first < 0 || first >= this.lineCount) { return; }
      this.controller.scrollToIndex(first, false, ScrollAlign.START);
    }));
  }

  private alignLineOffset(): void {
    if (this.lineViewport <= 0 || this.wrapLines || this.finding) { return; }
    const limit = Math.max(0, this.lineExtent - this.lineViewport);
    this.lineOffset = Math.min(this.restoreLineX || this.lineOffset, limit);
    if (this.lineOffset === this.restoreLineX) { this.restoreLineX = 0; }
  }

  private panLines(offset: number): void {
    if (this.wrapLines || this.finding || this.lineViewport <= 0) { return; }
    this.restoreLineX = 0;
    const end = Math.max(0, this.lineExtent - this.lineViewport);
    this.lineOffset = Math.max(0, Math.min(end, this.lineOrigin - offset));
  }

  private onPage(): void {
    // Sheet transitions can republish the same page as a fresh @Prop object.
    // Keep the active list, gesture offset and pending file watch in that case.
    if (this.watchFile) {
      const old = this.lastTextPage;
      this.lastTextPage = this.page.text && !this.page.note ? this.page : undefined;
      if (old && this.lastTextPage && old.path === this.page.path && old.kind === this.page.kind &&
        old.startLine === this.page.startLine && old.focusLine === this.page.focusLine &&
        old.truncated === this.page.truncated && old.size === this.page.size && old.text === this.page.text) { return; }
    }
    if (this.restoreTextLine <= 0) { this.restoreLineX = 0; }
    this.lineOffset = 0;
    this.lineExtent = 0;
    this.firstVisibleLine = 0;
    if (this.watchFile) { this.syncFileWatch(); }
    if (this.pdfControlsPath !== this.page.path || !this.pdf()) { this.pdfControlsPath = ''; }
    if (this.officeFindPath !== this.page.path || !this.office()) { this.officeFindPath = ''; }
    const formatted = !this.searchOnly && !this.terminalSearch && !this.page.note && !this.page.truncated &&
      (this.page.startLine ?? 1) === 1 && /\.html?$/i.test(this.page.name) &&
      (this.page.kind === PreviewKind.CODE || this.page.kind === PreviewKind.TEXT)
      ? staticHtmlDocument(this.page.text) : '';
    if (formatted !== this.htmlBody) {
      this.htmlRevision++;
      this.htmlBody = formatted;
    }
    if (this.rawMarkdownPath !== this.page.path) { this.rawMarkdownPath = ''; }
    if (this.rawTablePath !== this.page.path) { this.rawTablePath = ''; }
    this.table = !this.rawTablePath && this.spreadsheet() && !this.page.focusLine && (this.page.startLine ?? 1) === 1;
    const oldText = this.findText;
    const keepMatch: FileMatch | undefined = this.terminalSearch && this.finding &&
      this.findPath === this.page.path && oldText.length > 0 && this.page.text.startsWith(oldText) &&
      this.matches.length > 0 && this.matchIndex >= 0 && this.matchIndex < this.matches.length ?
      this.matches[this.matchIndex] : undefined;
    if (this.terminalSearch) { this.findText = this.page.text; }
    const lines: string[] = fileLines(this.page.text);
    if (this.findPath !== this.page.path || (!lines.length && !this.terminalSearch) || this.table) this.closeFind();
    this.findPath = this.page.path;
    this.lines = lines;
    this.rows.setData(lines);
    this.lineCount = lines.length;
    if (this.finding) {
      if (this.searchAcrossPages()) {
        this.syncMatchPage();
        return;
      }
      this.searchPage(false, keepMatch);
      // Without a match a new page must not inherit the old page's scroll offset.
      if (!this.matches.length) {
        const epoch: number = this.findEpoch;
        this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
          if (this.live && this.finding && epoch === this.findEpoch) this.controller.scrollToIndex(0, false, ScrollAlign.START);
        }));
      }
      return;
    }
    if (this.restoreTextLine > 0 && this.canRender()) { this.rawMarkdownPath = this.page.path; }
    this.markdown = !this.rawMarkdownPath && this.canRender() && (this.page.focusLine ?? 0) <= 1;
    this.locateLine();
  }

  private locateLine(): void {
    if (this.table || this.lineCount < 1 || this.markdown) {
      return;
    }
    const epoch = this.findEpoch;
    this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
      if (!this.live || epoch !== this.findEpoch || !this.lineCount || this.markdown || this.finding || this.table) {
        return;
      }
      if (this.restoreTextLine > 0) {
        const row = this.restoreTextLine - this.lineNumber(0);
        this.restoreTextLine = -1;
        const index = Math.max(0, Math.min(this.lineCount - 1, row));
        this.controller.scrollToIndex(index, false, ScrollAlign.START);
        const inset = this.readAnchor?.inset ?? 0;
        if (row === index && inset > 0) {
          this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
            if (this.live && epoch === this.findEpoch && !this.finding && !this.table && !this.markdown) {
              applyAnchorInset(this.controller, index, inset);
            }
          }));
        }
        return;
      }
      const index: number = (this.page.focusLine ?? 1) - this.lineNumber(0);
      this.controller.scrollToIndex(Math.min(this.lineCount - 1, Math.max(0, index - 3)), false, ScrollAlign.START);
    }));
  }

  private searchAcrossPages(): boolean {
    return this.fullSearchAvailable && this.fullSearch;
  }

  private cancelFind(): void {
    if (this.findTask !== undefined) {
      const task: taskpool.Task = this.findTask;
      this.findTask = undefined;
      try {
        taskpool.cancel(task);
      } catch (_err) {
        // The task may already have completed or been canceled.
      }
    }
    if (this.searching || this.copyingMatches) this.cancelAll();
    this.copyTicket++;
    this.copyingMatches = false;
    this.searching = false;
    this.findFailed = false;
    this.findReason = '';
    this.findLimited = false;
    if (this.findTimer >= 0) clearTimeout(this.findTimer);
    this.findTimer = -1;
    this.findEpoch++;
  }

  private closeFind(): void {
    this.cancelFind();
    this.finding = false;
    this.fullSearch = true;
    if (this.findWasMarkdown && this.findPath === this.page.path && this.canRender()) this.markdown = true;
    this.findWasMarkdown = false;
    this.findTerm = '';
    this.matchCase = false;
    this.wholeWord = false;
    this.pattern = false;
    this.findReason = '';
    this.findLimited = false;
    this.matches = [];
    this.matchIndex = -1;
    this.matchRow = -1;
  }

  private openFind(): void {
    this.findWasMarkdown = this.markdown;
    this.finding = true;
    this.markdown = false;
  }

  private focusFind(): void {
    if (!this.live || !this.finding) return;
    try {
      this.getUIContext().getFocusController().requestFocus('mobile-file-find');
    } catch (_err) {
      // A disappearing sheet can reject focus. Leave the field available for a manual tap.
    }
  }

  private searchPage(delay: boolean = false, keepMatch: FileMatch | undefined = undefined): void {
    this.cancelFind();
    this.matchRow = -1;
    this.matchIndex = -1;
    this.matches = [];
    if (!this.findTerm || !this.finding) return;
    const epoch: number = this.findEpoch;
    const search = (): void => {
      if (!this.live || this.findEpoch !== epoch) return;
      this.findTimer = -1;
      if (this.searchAcrossPages()) {
        this.searching = true;
        this.findAll(this.findTerm, this.matchCase, this.wholeWord, this.pattern).then((hits: FileMatch[] | undefined): void => {
          this.acceptSearch(epoch, hits);
        }).catch((_err: Object): void => { this.acceptSearch(epoch, undefined); });
        return;
      }
      if (this.pattern) {
        const lines: string[] = this.lines.slice();
        const term: string = this.findTerm;
        const matchCase: boolean = this.matchCase;
        const whole: boolean = this.wholeWord;
        try {
          const task: taskpool.Task = new taskpool.Task(searchPatternLinesResult, lines, term, matchCase, whole);
          this.findTask = task;
          taskpool.execute(task).then((value: Object): void => {
            if (!this.live || !this.finding || epoch !== this.findEpoch || this.findTask !== task) return;
            this.findTask = undefined;
            let text: string = '';
            if (typeof value === 'string') text = value;
            const outcome: PatternResult | undefined = parsePatternResult(text);
            if (outcome === undefined) {
              this.findFailed = true;
              this.findReason = 'invalid';
              this.findLimited = false;
              this.matchIndex = -1;
              this.matchRow = -1;
              this.matches = [];
              return;
            }
            if (!outcome.ok) {
              const cancelled: boolean = outcome.reason === 'cancelled';
              this.findFailed = !cancelled;
              this.findReason = cancelled ? '' : outcome.reason;
              this.findLimited = false;
              this.matchIndex = -1;
              this.matchRow = -1;
              this.matches = [];
              return;
            }
            this.findFailed = false;
            this.findReason = '';
            const hits: FileMatch[] = outcome.matches;
            this.findLimited = outcome.limited || hits.length >= FIND_MATCH_LIMIT;
            this.matches = hits;
            let kept: number = -1;
            if (keepMatch !== undefined) {
              for (let i: number = 0; i < this.matches.length; i++) {
                const hit: FileMatch = this.matches[i];
                if (hit.row === keepMatch.row && hit.start === keepMatch.start && hit.end === keepMatch.end) {
                  kept = i;
                  break;
                }
              }
            }
            if (kept >= 0) {
              this.matchIndex = kept;
              this.matchRow = this.matches[kept].row;
              this.scrollMatch();
              return;
            }
            this.stepMatch(1);
          }).catch((_err: Object): void => {
            if (!this.live || !this.finding || epoch !== this.findEpoch || this.findTask !== task) return;
            this.findTask = undefined;
            this.findFailed = true;
            this.findReason = '';
            this.findLimited = false;
            this.matchIndex = -1;
            this.matchRow = -1;
            this.matches = [];
          });
        } catch (_err) {
          this.findTask = undefined;
          this.findFailed = true;
          this.findReason = '';
        }
        return;
      }
      this.matches = findFileMatches(this.lines, this.findTerm, this.matchCase, this.wholeWord);
      this.findLimited = this.matches.length >= FIND_MATCH_LIMIT;
      let kept: number = -1;
      if (keepMatch !== undefined) {
        for (let i: number = 0; i < this.matches.length; i++) {
          const hit: FileMatch = this.matches[i];
          if (hit.row === keepMatch.row && hit.start === keepMatch.start && hit.end === keepMatch.end) {
            kept = i;
            break;
          }
        }
      }
      if (kept >= 0) {
        this.matchIndex = kept;
        this.matchRow = this.matches[kept].row;
        this.scrollMatch();
        return;
      }
      this.stepMatch(1);
    };
    if (delay) {
      this.findTimer = setTimeout(search, this.searchAcrossPages() ? 230 : 110);
    } else {
      search();
    }
  }

  private acceptSearch(epoch: number, hits: FileMatch[] | undefined): void {
    if (!this.live || !this.finding || epoch !== this.findEpoch || !this.searchAcrossPages()) return;
    this.searching = false;
    this.findFailed = !hits;
    this.findReason = '';
    this.matches = hits ?? [];
    this.findLimited = this.matches.length >= FIND_MATCH_LIMIT;
    this.stepMatch(1);
  }

  // On manual page changes keep global results, even when the page has no matches.
  private syncMatchPage(): void {
    const start = this.lineNumber(0) - 1;
    const end = start + this.lineCount;
    const current = this.matches[this.matchIndex];
    if (!current || current.row < start || current.row >= end) {
      this.matchIndex = this.matches.findIndex((hit: FileMatch): boolean => hit.row >= start && hit.row < end);
    }
    this.matchRow = this.matchIndex < 0 ? -1 : this.matches[this.matchIndex].row - start;
    if (!this.searching && this.findTimer < 0) this.scrollMatch();
  }

  private stepMatch(delta: number): void {
    const count: number = this.matches.length;
    if (!this.finding || !count) return;
    const global: boolean = this.searchAcrossPages();
    const first = global ? this.lineNumber(0) - 1 : 0;
    if (global && this.matchIndex < 0) {
      const next = this.matches.findIndex((hit: FileMatch): boolean => hit.row >= first);
      const anchor = next < 0 ? count : next;
      this.matchIndex = (anchor + (delta < 0 ? count - 1 : 0)) % count;
    } else {
      this.matchIndex = (this.matchIndex + delta + count) % count;
    }
    const row = this.matches[this.matchIndex].row;
    if (global && (row < first || row >= first + this.lineCount)) {
      this.findEpoch++;
      this.matchRow = -1;
      if (!this.revealMatch(row)) this.findFailed = true;
      return;
    }
    this.matchRow = row - first;
    this.scrollMatch();
  }

  private scrollMatch(): void {
    const epoch: number = ++this.findEpoch;
    this.getUIContext().postFrameCallback(new FileFocusCallback((): void => {
      if (!this.live || epoch !== this.findEpoch || !this.finding || !this.lineCount) return;
      if (this.matchRow < 0) this.controller.scrollToIndex(0, false, ScrollAlign.START);
      else this.controller.scrollToIndex(this.matchRow, false, ScrollAlign.CENTER);
    }));
  }

  private quoteMatchedRows(): void {
    if (!this.terminalSearch || !this.onQuoteMatches || !this.live || !this.finding || this.searching ||
      this.copyingMatches || this.findTimer >= 0 || !this.matches.length || this.loading || this.toolsOpen ||
      this.findPath !== this.page.path) { return; }
    const text: string = matchingLines(this.lines, this.matches);
    if (text) { this.onQuoteMatches(this.page, text); }
  }

  private async copyMatchedRows(): Promise<void> {
    if (!this.live || !this.finding || this.searching || this.copyingMatches || this.findTimer >= 0 ||
      !this.matches.length || this.loading || this.toolsOpen) { return; }
    const ticket = ++this.copyTicket;
    const path = this.page.path;
    const term = this.findTerm;
    const matches = this.matches;
    this.copyingMatches = true;
    try {
      const text = this.searchAcrossPages() ? await this.readMatchLines(matches) : matchingLines(this.lines, matches);
      if (!this.live || ticket !== this.copyTicket || !this.finding || this.toolsOpen || this.page.path !== path ||
        this.findTerm !== term || this.matches !== matches) { return; }
      if (text) {
        copyMobileText(this.getUIContext(), text);
      } else {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.mobile_copy_hits_failed') });
      }
    } finally {
      if (this.live && ticket === this.copyTicket) { this.copyingMatches = false; }
    }
  }

  // 行号已按升序排列。仅为视口内的行构造高亮，密集行限制单次创建的 Span 数量。
  private firstMatchAt(row: number): number {
    let lo = 0;
    let hi = this.matches.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.matches[mid].row < row) { lo = mid + 1; } else { hi = mid; }
    }
    return lo;
  }

  private matchSpans(line: string, index: number): MatchSpan[] {
    const row = this.searchAcrossPages() ? this.lineNumber(index) - 1 : index;
    const first = this.firstMatchAt(row);
    const end = this.firstMatchAt(row + 1);
    const spans: MatchSpan[] = [];
    let start = 0;
    const selected = this.matchIndex;
    const left = selected >= first && selected < end
      ? Math.max(first, Math.min(end - 96, selected - 48)) : first;
    for (let i = left; i < Math.min(end, left + 96); i++) {
      const hit = this.matches[i];
      if (hit.start < start || hit.end <= hit.start || hit.end > line.length) { continue; }
      if (hit.start > start) { spans.push({ start: start, end: hit.start, kind: 0 }); }
      spans.push({ start: hit.start, end: hit.end, kind: i === selected ? 2 : 1 });
      start = hit.end;
    }
    if (start < line.length) { spans.push({ start: start, end: line.length, kind: 0 }); }
    return spans;
  }

  private findButtonEnabled(kind: string): boolean {
    if (kind === 'open') return !this.loading;
    return kind === 'close' || this.matches.length > 0;
  }

  @Builder
  FindButton(icon: Resource, label: Resource, kind: string, action: () => void) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(icon).fontSize(17).fontColor([this.findButtonEnabled(kind) ? Light.TEXT : Light.TEXT_TERTIARY])
    }.height(36).width(36).backgroundColor(Color.Transparent)
    .accessibilityText(label).focusOnTouch(false).enabled(this.findButtonEnabled(kind)).onClick(action)
  }

  @Builder
  FindBar() {
    Column({ space: 4 }) {
      Row({ space: 2 }) {
        TextInput({ text: this.findTerm, placeholder: this.terminalSearch ? $r('app.string.mobile_terminal_find_hint') :
          this.searchOnly ? $r('app.string.mobile_plan_find_hint') : $r('app.string.mobile_find_file') })
          .id('mobile-file-find').layoutWeight(1).height(38).fontSize(14)
          .fontColor(Light.TEXT).backgroundColor(Light.SURFACE_ALT)
          .maxLength(256).enterKeyType(EnterKeyType.Search)
          .onAppear((): void => { this.focusFind(); })
          .onChange((value: string): void => { this.findTerm = value; this.searchPage(true); })
          .onSubmit((): void => {
            if (this.findTimer >= 0) this.searchPage();
            else this.stepMatch(1);
          })
        if (this.searching) {
          LoadingProgress().width(20).height(20).color(Light.ACCENT).margin({ left: 4 })
        } else {
          Text(`${this.matchIndex + 1}/${this.matches.length}${this.matches.length >= 2000 ? '+' : ''}`)
            .fontSize(12).fontColor(Light.TEXT_SECONDARY).margin({ left: 4 })
        }
        this.FindButton($r('sys.symbol.chevron_up'), $r('app.string.mobile_find_prev'), 'prev',
          (): void => { this.stepMatch(-1); })
        this.FindButton($r('sys.symbol.chevron_down'), $r('app.string.mobile_find_next'), 'next',
          (): void => { this.stepMatch(1); })
        this.FindButton($r('sys.symbol.xmark'), $r('app.string.mobile_find_close'), 'close', (): void => {
          if (this.searchOnly) this.onCloseSearch();
          else this.closeFind();
        })
      }.width('100%')
      Scroll() {
        Row({ space: 6 }) {
          Button($r('app.string.mobile_find_case')).height(30).fontSize(12).padding({ left: 10, right: 10 })
            .fontColor(this.matchCase ? Light.ACCENT : Light.TEXT_SECONDARY)
            .backgroundColor(this.matchCase ? Light.ACCENT_SOFT : Light.SURFACE_ALT)
            .focusOnTouch(false).accessibilityChecked(this.matchCase)
            .onClick((): void => { this.matchCase = !this.matchCase; this.searchPage(); })
          Button($r('app.string.mobile_find_whole')).height(30).fontSize(12).padding({ left: 10, right: 10 })
            .fontColor(this.wholeWord ? Light.ACCENT : Light.TEXT_SECONDARY)
            .backgroundColor(this.wholeWord ? Light.ACCENT_SOFT : Light.SURFACE_ALT)
            .focusOnTouch(false).accessibilityChecked(this.wholeWord)
            .onClick((): void => { this.wholeWord = !this.wholeWord; this.searchPage(); })
          Button($r('app.string.mobile_find_pattern')).height(30).fontSize(12).padding({ left: 10, right: 10 })
            .fontColor(this.pattern ? Light.ACCENT : Light.TEXT_SECONDARY)
            .backgroundColor(this.pattern ? Light.ACCENT_SOFT : Light.SURFACE_ALT)
            .focusOnTouch(false).accessibilityChecked(this.pattern)
            .onClick((): void => { this.pattern = !this.pattern; this.searchPage(); })
          if (this.terminalSearch && this.onQuoteMatches && this.matches.length > 0 && !this.searching) {
            Button($r('app.string.chat_quote'))
              .height(30).fontSize(12).padding({ left: 9, right: 9 })
              .fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
              .enabled(!this.copyingMatches && !this.loading).focusOnTouch(false)
              .onClick((): void => { this.quoteMatchedRows(); })
          }
          if (this.matches.length > 0 && !this.searching) {
            Button($r('app.string.mobile_copy_hits'))
              .height(30).fontSize(12).padding({ left: 9, right: 9 })
              .fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT)
              .enabled(!this.copyingMatches && !this.loading).focusOnTouch(false)
              .onClick((): void => { this.copyMatchedRows().catch((_err: Object) => {}); })
          }
          if (this.terminalSearch && this.terminalNewer) {
            Button($r('app.string.mobile_terminal_update_output'))
              .height(30).fontSize(12).padding({ left: 10, right: 10 })
              .fontColor(Light.ACCENT)
              .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .focusable(false).focusOnTouch(false)
              .onClick((): void => { this.onRefreshTerminal(); })
          }
          if (this.fullSearchAvailable) {
            Button(this.fullSearch ? $r('app.string.mobile_find_full') : $r('app.string.mobile_find_local'))
              .height(30).fontSize(12).padding({ left: 10, right: 10 })
              .fontColor(Light.ACCENT).backgroundColor(Light.ACCENT_SOFT).focusOnTouch(false)
              .onClick((): void => { this.fullSearch = !this.fullSearch; this.searchPage(); })
          }
          if (this.page.truncated && !this.searchAcrossPages()) {
            Text($r('app.string.mobile_find_partial', this.lineNumber(0), this.lineNumber(Math.max(0, this.lineCount - 1))))
              .fontSize(11).fontColor(Light.TEXT_TERTIARY)
          }
        }
      }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).height(32).align(Alignment.Start).width('100%')
      if (this.pattern && patternUnsupported(this.findTerm)) {
        Text($r('app.string.mobile_find_pattern_hint'))
          .fontSize(12).fontColor(Light.TEXT_TERTIARY).width('100%')
      } else if (this.pattern && this.findTerm.length > 0) {
        Text($r('app.string.mobile_find_pattern_line'))
          .fontSize(12).fontColor(Light.TEXT_TERTIARY).width('100%')
      }
      if (this.findFailed || this.findLimited) {
        Text(this.findFailed ? (this.pattern ? (this.findReason === 'unsupported' ? $r('app.string.mobile_find_pattern_unsupported') :
          this.findReason === 'complex' ? $r('app.string.mobile_find_pattern_complex') :
          this.findReason === 'invalid' ? $r('app.string.mobile_find_pattern_invalid') :
          $r('app.string.mobile_find_pattern_failed')) : $r('app.string.mobile_find_failed')) : $r('app.string.mobile_find_limit'))
          .fontSize(12).fontColor(Light.WARNING).width('100%')
      }
    }.width('100%')
  }

  @Builder
  ReaderLine(line: string, index: number) {
    Row({ space: 9 }) {
      Text(this.lineNumber(index).toString())
        .fontFamily(this.codeFamily)
        .fontSize(11)
        .lineHeight(21)
        .fontColor((this.finding ? this.matchRow === index : this.lineNumber(index) === this.page.focusLine) ? Light.ACCENT : Light.TEXT_TERTIARY)
        .width(40)
        .textAlign(TextAlign.End)
      if (this.wrapLines || this.finding) {
        Text() {
          if (this.finding && this.matches.length > 0 && line.length > 0) {
            ForEach(this.matchSpans(line, index), (part: MatchSpan) => {
              if (part.kind === 0) {
                Span(line.slice(part.start, part.end))
              } else {
                Span(line.slice(part.start, part.end))
                  .fontColor(part.kind === 2 ? Light.ON_ACCENT : Light.ACCENT)
                  .fontWeight(part.kind === 2 ? FontWeight.Bold : FontWeight.Medium)
                  .textBackgroundStyle({ color: part.kind === 2 ? Light.ACCENT : Light.ACCENT_SOFT, radius: 4 })
              }
            }, (part: MatchSpan): string => part.start + ':' + part.end + ':' + part.kind)
          } else {
            Span(line.length > 0 ? line : ' ')
          }
        }
          .fontFamily(this.codeFamily)
          .fontSize(13)
          .lineHeight(21)
          .fontColor(Light.TEXT)
          .wordBreak(WordBreak.BREAK_ALL)
          .layoutWeight(1)
          .copyOption(CopyOptions.LocalDevice)
      } else {
        Scroll() {
          Text(line.length > 0 ? line : ' ')
            .fontFamily(this.codeFamily).fontSize(13).lineHeight(21).fontColor(Light.TEXT)
            .maxLines(1).copyOption(CopyOptions.LocalDevice)
            .onAreaChange((_before: Area, area: Area): void => {
              this.lineExtent = Math.max(this.lineExtent, Number(area.width));
              this.alignLineOffset();
            })
            .translate({ x: -this.lineOffset })
        }
        .scrollable(ScrollDirection.Horizontal).align(Alignment.Start)
        .enableScrollInteraction(false).scrollBar(BarState.Off).layoutWeight(1).clip(true)
        .onAreaChange((_before: Area, area: Area): void => {
          this.lineViewport = Number(area.width);
          this.alignLineOffset();
        })
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
    .padding({ top: 3, bottom: 3, right: 8 })
    .borderRadius(7)
    .backgroundColor((this.finding ? this.matchRow === index : this.lineNumber(index) === this.page.focusLine) ? Light.ACCENT_SOFT : Color.Transparent)
  }

  @Builder
  ReaderAction(label: Resource, action: () => void) {
    Button(label)
      .fontSize(13)
      .height(40)
      .padding({ left: 10, right: 10 })
      .fontColor(Light.ACCENT)
      .backgroundColor(Color.Transparent)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .onClick(action)
  }

  @Builder
  OfficeEditAction(path: string) {
    Button($r('app.string.mobile_files_edit_copy'))
      .fontSize(13)
      .height(40)
      .padding({ left: 10, right: 10 })
      .fontColor(Light.ACCENT)
      .backgroundColor(Color.Transparent)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .focusOnTouch(false)
      .onClick((): void => { this.requestEditOfficeCopy(path); })
  }

  @Builder
  PageAction(label: Resource, action: () => void) {
    Button(label)
      .fontSize(13).height(40).padding({ left: 10, right: 10 }).fontColor(Light.ACCENT)
      .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
      .systemMaterial(actionButtonMaterial(neutralTint()))
      .focusOnTouch(false)
      .onClick(action)
  }

  private canExportOriginal(): boolean {
    return !this.referenceOnly && !this.loading && !this.attaching && this.page.size > 0 && this.page.size <= 16777216;
  }

  @Builder
  ShareOriginalButton() {
    Button({ type: ButtonType.Circle }) {
      WebUiIcon({ glyph: WebUiGlyph.SHARE, iconSize: 19, color: neutralText() })
    }
    .width(44).height(44)
    .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
    .systemMaterial(actionButtonMaterial(neutralTint()))
    .accessibilityText($r('app.string.mobile_files_share_original'))
    .id('mobile-share-original')
    .enabled(this.canExportOriginal())
    .onClick((): void => { this.onShareFile?.(); })
  }

  private pageCopyText(): string {
    const text = this.page.text;
    // Workspace pages are joined with LF. Only a complete UTF-8 page can prove the missing final byte.
    if (this.watchFile && !this.page.note && !this.page.truncated && this.page.startLine === 1 &&
      this.page.nextLine === undefined && this.page.size > text.length &&
      new util.TextEncoder().encodeInto(text).byteLength + 1 === this.page.size) {
      return text + '\n';
    }
    return text;
  }

  /** 仅用户可见公共目录内的真实文件才交给系统定位；沙箱/引用页/已发送副本不显示入口。 */
  private canLocateFile(): boolean {
    if (!this.onLocateFile || this.searchOnly || this.referenceOnly || this.sent || this.page.note) return false;
    const path: string = this.page.path;
    const root: string = '/storage/Users/currentUser/';
    if (path.indexOf(root) !== 0 || path.indexOf('\\') >= 0) return false;
    const segments: string[] = path.substring(root.length).split('/');
    for (let i = 0; i < segments.length; i++) {
      if (segments[i] === '.' || segments[i] === '..') return false;
    }
    return true;
  }

  private toolsHas(kind: string): boolean {
    if (kind === 'wrap') return !this.table && !this.markdown && !this.searchOnly && !this.page.note && this.page.text.length > 0;
    if (kind === 'auto') return !!this.watchFile && !!this.onAutoRefresh && !this.page.note && !this.sent && !this.referenceOnly && !this.searchOnly;
    if (kind === 'reload') return !!this.onReloadFile && !this.sent && !this.searchOnly && !this.referenceOnly &&
      !this.loading && !this.attaching && !this.imageOcrOpen && this.pdfControlsPath !== this.page.path &&
      this.officeFindPath !== this.page.path;
    if (kind === 'copyPath') return !this.sent;
    if (kind === 'copyPage') return !this.table && this.page.text.length > 0;
    if (kind === 'render') return this.canRender();
    if (kind === 'sheet') return this.spreadsheet() && this.page.kind !== PreviewKind.BINARY;
    if (kind === 'original') return !!this.onPreviewOriginal && !this.sent && !this.searchOnly && !this.referenceOnly &&
      !this.page.note && /\.(docx?|pptx?|xlsx?)$/i.test(this.page.name) && canIUse('SystemCapability.FileManagement.FilePreview.Core');
    if (kind === 'edit') return this.canEditOfficeCopy();
    if (kind === 'openWith') return !!this.onOpenWith && !this.searchOnly && !this.referenceOnly && !this.page.note;
    if (kind === 'share') return !!this.onShareFile && !this.searchOnly && !this.referenceOnly && !this.page.note;
    if (kind === 'save') return !this.page.note && !this.referenceOnly && this.pdfControlsPath !== this.page.path;
    if (kind === 'locate') return this.canLocateFile();
    return false;
  }

  private toolsDividerAfter(kind: string): boolean {
    const order: string[] = ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'original', 'edit', 'openWith', 'share', 'save', 'locate'];
    let seen = false;
    for (let i = 0; i < order.length; i++) {
      const key: string = order[i];
      if (key === kind) {
        seen = true;
      } else if (seen && this.toolsHas(key)) {
        return true;
      }
    }
    return false;
  }

  @Builder
  FileToolsRow(icon: Resource, label: Resource, requiresOriginal: boolean, divider: boolean, action: () => void) {
    Column() {
      Row({ space: 12 }) {
        Stack({ alignContent: Alignment.Center }) {
          SymbolGlyph(icon)
            .fontSize(18)
            .fontColor([Light.ICON])
        }
        .width(28)
        .height(28)
        Text(label)
          .fontSize(15)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .layoutWeight(1)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .constraintSize({ minHeight: 52 })
      .padding({ left: 16, right: 16 })
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .enabled(!requiresOriginal || this.canExportOriginal())
      .opacity(!requiresOriginal || this.canExportOriginal() ? 1 : 0.4)
      .accessibilityGroup(true)
      .onClick(action)
      if (divider) {
        Divider()
          .strokeWidth(0.5)
          .color(Light.DIVIDER)
          .margin({ left: 56, right: 16 })
      }
    }
    .width('100%')
  }

  @Builder
  FileToolsToggle(icon: Resource, label: Resource, enabled: boolean, divider: boolean,
    change: (value: boolean) => void) {
    Row({ space: 12 }) {
      Stack() {
        SymbolGlyph(icon).fontSize(18).fontColor([Light.ICON])
      }.width(28).height(28)
      Text(label).layoutWeight(1).fontSize(15).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
      Toggle({ type: ToggleType.Switch, isOn: enabled })
        .selectedColor(Light.ACCENT).accessibilityText(label).onChange(change)
    }.width('100%').constraintSize({ minHeight: 52 }).padding({ left: 16, right: 16 })
    if (divider) {
      Divider().strokeWidth(0.5).color(Light.DIVIDER).margin({ left: 56, right: 16 })
    }
  }

  @Builder
  MinimalHeader() {
    Row({ space: 4 }) {
      if (!this.table && this.page.text.length > 0) {
        this.FindButton($r('sys.symbol.magnifyingglass'), $r('app.string.mobile_find_file'), 'open',
          (): void => { this.openFind(); })
      }
      Blank()
      if (this.embeddedImage()) {
        Button($r('app.string.mobile_files_attach'))
          .fontSize(13)
          .height(40)
          .padding({ left: 12, right: 12 })
          .fontColor(Light.ACCENT)
          .backgroundColor(Color.Transparent)
          .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
          .focusOnTouch(false)
          .enabled(!this.loading && !this.attaching && !this.readOnly)
          .visibility(this.readOnly ? Visibility.None : Visibility.Visible)
          .onClick((): void => { this.onAttachFile(); })
      }
      Button($r('app.string.mobile_file_more'))
        .fontSize(13)
        .height(40)
        .padding({ left: 12, right: 12 })
        .fontColor(Light.ACCENT)
        .backgroundColor(Color.Transparent)
        .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
        .focusOnTouch(false)
        .onClick((): void => {
          // Reserve the menu's natural height before the sheet begins to shrink.
          let rows: number = 0;
          for (const key of ['copyPath', 'copyPage', 'wrap', 'reload', 'auto', 'render', 'sheet', 'original', 'edit', 'openWith', 'share', 'save', 'locate']) {
            if (this.toolsHas(key)) { rows++; }
          }
          this.onToolsHeight?.(rows * 53);
          this.onTools(true);
        })
    }
    .width('100%')
    .visibility(this.imageOcrOpen ? Visibility.None : this.finding ? Visibility.Hidden : Visibility.Visible)
  }

  @Builder
  ToolsPage() {
    Scroll() {
      Column() {
        if (this.toolsHas('copyPath')) {
          this.FileToolsRow($r('sys.symbol.link'), $r('app.string.mobile_files_copy_path'), false,
            this.toolsDividerAfter('copyPath'), (): void => {
              copyMobileText(this.getUIContext(), this.page.path);
              this.onTools(false);
            })
        }
        if (this.toolsHas('copyPage')) {
          this.FileToolsRow($r('sys.symbol.doc_text'), $r('app.string.mobile_files_copy_page'), false,
            this.toolsDividerAfter('copyPage'), (): void => {
              copyMobileText(this.getUIContext(), this.pageCopyText());
              this.onTools(false);
            })
        }
        if (this.toolsHas('wrap')) {
          this.FileToolsToggle($r('sys.symbol.textformat'), $r('app.string.chat_code_wrap'), this.wrapLines,
            this.toolsDividerAfter('wrap'), (enabled: boolean): void => { this.setLineWrap(enabled); })
        }
        if (this.toolsHas('reload')) {
          this.FileToolsRow($r('sys.symbol.arrow_clockwise'), $r('app.string.mobile_files_refresh'), false,
            this.toolsDividerAfter('reload'), (): void => {
              this.onTools(false);
              this.onReloadFile?.(this.reloadAnchor());
            })
        }
        if (this.toolsHas('auto')) {
          this.FileToolsToggle($r('sys.symbol.clock'), $r('app.string.mobile_files_auto_refresh'), this.autoRefresh,
            this.toolsDividerAfter('auto'), (enabled: boolean): void => { this.onAutoRefresh?.(enabled); })
        }
        if (this.toolsHas('render')) {
          if (this.markdown) {
            this.FileToolsRow($r('sys.symbol.textformat'), $r('app.string.mobile_file_tools_raw'), false,
              this.toolsDividerAfter('render'), (): void => {
                this.rawMarkdownPath = this.page.path;
                this.markdown = false;
                this.locateLine();
                this.onTools(false);
              })
          } else {
            this.FileToolsRow($r('sys.symbol.textformat'), $r('app.string.mobile_file_tools_formatted'), false,
              this.toolsDividerAfter('render'), (): void => {
                this.rawMarkdownPath = '';
                this.markdown = true;
                this.onTools(false);
              })
          }
        }
        if (this.toolsHas('sheet')) {
          if (this.table) {
            this.FileToolsRow($r('sys.symbol.doc_text'), $r('app.string.mobile_file_tools_raw'), false,
              this.toolsDividerAfter('sheet'), (): void => {
                this.rawTablePath = this.page.path;
                this.table = false;
                this.locateLine();
                this.onTools(false);
              })
          } else {
            this.FileToolsRow($r('sys.symbol.list_bullet'), $r('app.string.mobile_file_tools_table'), false,
              this.toolsDividerAfter('sheet'), (): void => {
                this.rawTablePath = '';
                this.table = true;
                this.onTools(false);
              })
          }
        }
        if (this.toolsHas('original')) {
          this.FileToolsRow($r('sys.symbol.doc_text'), $r('app.string.mobile_original_preview'), true,
            this.toolsDividerAfter('original'), (): void => {
              this.onPreviewOriginal?.();
              this.onTools(false);
            })
        }
        if (this.toolsHas('edit')) {
          this.FileToolsRow($r('sys.symbol.square_and_pencil'), $r('app.string.mobile_files_edit_copy'), false,
            this.toolsDividerAfter('edit'), (): void => {
              this.requestEditOfficeCopy(this.page.path);
              this.onTools(false);
            })
        }
        if (this.toolsHas('openWith')) {
          this.FileToolsRow($r('sys.symbol.arrow_up_right'), $r('app.string.mobile_files_open_with'), true,
            this.toolsDividerAfter('openWith'), (): void => {
              this.onOpenWith?.();
              this.onTools(false);
            })
        }
        if (this.toolsHas('share')) {
          this.FileToolsRow($r('sys.symbol.share'), $r('app.string.mobile_files_share_original'), true,
            this.toolsDividerAfter('share'), (): void => {
              this.onShareFile?.();
              this.onTools(false);
            })
        }
        if (this.toolsHas('save')) {
          this.FileToolsRow($r('sys.symbol.arrow_down'), $r('app.string.mobile_files_save_original'), true,
            this.toolsDividerAfter('save'), (): void => {
              this.onSaveFile();
              this.onTools(false);
            })
        }
        if (this.toolsHas('locate')) {
          this.FileToolsRow($r('sys.symbol.folder'), $r('app.string.mobile_files_locate_file'), false,
            this.toolsDividerAfter('locate'), (): void => {
              this.onLocateFile?.();
              this.onTools(false);
            })
        }
      }
      .width('100%')
      .backgroundColor(Light.SURFACE_ELEVATED)
      .borderRadius(16)
      .clip(true)
      .onAreaChange((_old: Area, area: Area): void => { this.onToolsHeight?.(Number(area.height)); })
    }
    .align(Alignment.TopStart)
    .scrollBar(BarState.Auto)
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, bottom: 12 })
  }

  @Builder
  ReaderPage() {
    Column({ space: 9 }) {
      if (this.fileToolsEnabled()) {
        if (this.officeFindPath !== this.page.path && this.pdfControlsPath !== this.page.path) {
          this.MinimalHeader()
        }
      } else {
        Row({ space: 3 }) {
        Button({ type: ButtonType.Circle }) {
          WebUiIcon({ glyph: WebUiGlyph.COPY, iconSize: 17, color: Light.TEXT_SECONDARY })
        }
        .width(40)
        .height(40)
        .backgroundColor(Color.Transparent)
        .visibility(this.sent ? Visibility.None : Visibility.Visible)
        .accessibilityText($r('app.string.mobile_files_copy_path'))
        .onClick((): void => { copyMobileText(this.getUIContext(), this.page.path); })
        Text(this.referenceOnly ? '' : this.page.path)
          .fontSize(12)
          .lineHeight(17)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
          .copyOption(CopyOptions.LocalDevice)
        if (this.canEditOfficeCopy()) {
          this.OfficeEditAction(this.page.path)
        }
        if (this.canRender()) {
          if (this.markdown) {
            this.ReaderAction($r('app.string.mobile_files_raw'), (): void => {
              this.rawMarkdownPath = this.page.path;
              this.markdown = false;
              this.locateLine();
            })
          } else {
            this.ReaderAction($r('app.string.mobile_files_markdown'), (): void => {
              this.rawMarkdownPath = '';
              this.markdown = true;
            })
          }
        }
        if (this.spreadsheet() && this.page.kind !== PreviewKind.BINARY) {
          if (this.table) {
            this.ReaderAction($r('app.string.mobile_files_raw'), (): void => {
              this.rawTablePath = this.page.path;
              this.table = false;
              this.locateLine();
            })
          } else {
            this.ReaderAction($r('app.string.mobile_table_view'), (): void => {
              this.rawTablePath = '';
              this.table = true;
            })
          }
        }
        if (this.sent && this.pdfControlsPath === this.page.path && this.toolsHas('share')) {
          this.ShareOriginalButton()
        }
        if (!this.table && this.page.text.length > 0) {
          this.FindButton($r('sys.symbol.magnifyingglass'), $r('app.string.mobile_find_file'), 'open',
            (): void => { this.openFind(); })
          this.ReaderAction($r('app.string.mobile_files_copy_page'), (): void => {
            copyMobileText(this.getUIContext(), this.page.text);
          })
        }
      }
      .width('100%')
      .visibility(this.searchOnly || this.finding || (this.referenceOnly && !!this.page.imageSource) || (this.sent && this.page.kind === PreviewKind.BINARY) ? Visibility.None : Visibility.Visible)
      }
      if (this.finding) {
        this.FindBar()
      }
      if (this.page.note) {
        Text(this.page.note)
          .fontSize(13)
          .fontColor(this.page.text ? Light.WARNING : Light.DANGER)
          .width('100%')
          .copyOption(CopyOptions.LocalDevice)
      }
      if (this.page.imageSource && !this.imageFailed) {
        if (this.referenceOnly) {
          MobileHistoryImage({
            source: this.page.imageSource ?? '', readOnly: true, previewOnly: true,
            onDecodeFailed: (): void => { this.imageFailed = true; }
          }).width('100%').layoutWeight(1)
        } else if (this.embeddedImage()) {
          MobileHistoryImage({
            source: this.page.imageSource ?? '',
            actionBusy: this.loading || this.attaching,
            readOnly: this.readOnly,
            ocrOpen: this.imageOcrOpen,
            onOcrChange: this.onImageOcrChange,
            onShare: this.onWorkspaceImageShare,
            onImageAction: this.onWorkspaceImageAction,
            onInsertText: this.draftWriter(this.page.path),
            onDecodeFailed: (): void => { this.imageFailed = true; }
          }).width('100%').layoutWeight(1)
        } else {
          Image(this.page.imageSource)
            .objectFit(ImageFit.Contain)
            .width('100%')
            .layoutWeight(1)
            .borderRadius(14)
            .autoResize(true)
            .onError((): void => { this.imageFailed = true; })
        }
      } else if (this.table) {
        ForEach([this.page.path], (path: string) => {
          MobileTablePreview({
            readAnchor: this.readAnchor,
            bindAnchor: (read: () => MobileReadAnchor | undefined): void => { this.currentAnchor = read; },
            bindBusy: (read: () => boolean): void => { this.readerBusy = read; },
            workbook: /\.xlsx?$/i.test(this.page.name),
            legacy: this.page.name.toLowerCase().endsWith('.xls'),
            byteSize: this.page.size, tab: this.page.name.toLowerCase().endsWith('.tsv'),
            insert: this.draftWriter(path),
            read: (): Promise<Uint8Array | undefined> => this.readDocument(path)
          }).layoutWeight(1)
        }, (path: string): string => path)
      } else if (this.office()) {
        ForEach([this.page.path], (path: string) => {
          MobileOfficePreview({
            onPicture: (source: string): void => { this.openIllustration(path, source); },
            readAnchor: this.readAnchor,
            bindAnchor: (read: () => MobileReadAnchor | undefined): void => { this.currentAnchor = read; },
            bindBusy: (read: () => boolean): void => { this.readerBusy = read; },
            onFinding: (finding: boolean): void => {
              if (this.live && this.page.path === path) { this.officeFindPath = finding ? path : ''; }
            },
            byteSize: this.page.size, slides: /\.pptx?$/i.test(this.page.name),
            legacy: /\.(doc|ppt)$/i.test(this.page.name),
            insert: this.draftWriter(path),
            read: (): Promise<Uint8Array | undefined> => this.readDocument(path)
          }).layoutWeight(1)
        }, (path: string): string => path)
      } else if (this.pdf()) {
        ForEach([this.page.path], (path: string) => {
          MobilePdfPreview({
            bindBusy: (read: () => boolean): void => { this.readerBusy = read; },
            readingKey: this.pdfOwner ? JSON.stringify([this.pdfOwner, path]) : '',
            byteSize: this.page.size,
            onControlsChange: (busy: boolean): void => {
              if (this.live && this.page.path === path) { this.pdfControlsPath = busy ? path : ''; }
            },
            insert: this.draftWriter(path),
            read: (): Promise<Uint8Array | undefined> => this.readDocument(path)
          }).layoutWeight(1)
        }, (path: string): string => path)
      } else if (this.page.kind === PreviewKind.BINARY || this.imageFailed) {
        Column({ space: 12 }) {
          Image(fileArtwork(this.page.name)).width(48).height(48)
          Text(this.page.name).maxLines(2).fontColor(Light.TEXT).textAlign(TextAlign.Center)
          Text(formatBytes(this.page.size)).fontSize(13).fontColor(Light.TEXT_SECONDARY)
        }.layoutWeight(1).justifyContent(FlexAlign.Center)
      } else if (this.markdown && this.htmlBody) {
        ForEach([this.htmlRevision], (revision: number) => {
          StaticFileView({
            documentText: this.htmlBody,
            onFailure: (): void => {
              if (this.live && this.htmlRevision === revision) { this.markdown = false; }
            }
          }).layoutWeight(1).width('100%').borderRadius(14).clip(true)
        }, (revision: number): string => revision.toString())
      } else if (this.markdown) {
        Scroll(this.markdownScroller) {
          MarkdownView({
            text: this.page.text,
            workspace: this.workspace,
            documentPath: this.workspace ? this.page.path : '',
            pictureId: this.workspace ? this.page.path : '',
            previewDocument: true,
            loadPicture: this.loadPicture,
            onFileLink: this.onFileLink,
            textColor: Light.TEXT,
            secondaryColor: Light.TEXT_SECONDARY,
            accentColor: Light.ACCENT,
            codeBackground: Light.SURFACE_ALT,
            dividerColor: Light.DIVIDER,
            bodyFamily: this.bodyFamily,
            codeFamily: this.codeFamily,
            bodySize: 15,
            codeSize: 13
          })
        }
        .width('100%')
        .layoutWeight(1)
        .align(Alignment.TopStart)
        .initialOffset({ yOffset: this.markdownInitialY() })
        .onAppear((): void => {
          this.markdownStartConsumed = true;
          this.markdownScrollLive = true;
        })
        .onDisAppear((): void => {
          this.markdownScrollLive = false;
        })
        .scrollBar(BarState.Auto)
        .padding({ left: 8, right: 8, top: 4 })
      } else if (this.lineCount > 0) {
        List({ scroller: this.controller }) {
          LazyForEach(this.rows, (line: string, index: number) => {
            ListItem() {
              this.ReaderLine(line, index)
            }
          }, (line: string, index: number): string => this.lineNumber(index).toString() + ':' + line)
        }
        .width('100%')
        .layoutWeight(1)
        .cachedCount(4)
        .onScrollIndex((first: number): void => { if (first >= 0) { this.firstVisibleLine = first; } })
        .parallelGesture(PanGesture({ fingers: 1, direction: PanDirection.Horizontal, distance: 6 })
          .onActionStart((): void => { this.lineOrigin = this.lineOffset; })
          .onActionUpdate((event: GestureEvent): void => { this.panLines(event.offsetX); }))
        .onAreaChange((before: Area, after: Area): void => {
          if (this.terminalSearch && this.finding && this.matchRow >= 0 && before.height !== after.height) {
            this.scrollMatch();
          }
        })
        .scrollBar(BarState.Auto)
        .borderRadius(13)
        .backgroundColor(Light.PRESS_BG)
        .padding({ top: 6, bottom: 6 })
      } else if (!this.page.note) {
        Text($r('app.string.mobile_files_blank'))
          .fontSize(14)
          .fontColor(Light.TEXT_SECONDARY)
          .layoutWeight(1)
      } else {
        Blank()
      }
      if (!this.searchOnly && !this.pdf() && !this.office() && !this.table &&
        (this.page.previousLine !== undefined || this.page.nextLine !== undefined)) {
        MobileSheetActions({ actionHeight: 40 }) {
          Row() {
            if (this.page.previousLine !== undefined) {
              this.PageAction($r('app.string.mobile_files_previous'), (): void => {
                if (!this.loading && this.page.previousLine !== undefined) {
                  this.onPageRequest(this.page.previousLine);
                }
              })
            }
            Blank()
            if (this.loading) {
              LoadingProgress().width(20).height(20).color(Light.ACCENT)
            } else if (this.lineCount > 0) {
              Text($r('app.string.mobile_files_range', this.lineNumber(0), this.lineNumber(this.lineCount - 1)))
                .fontSize(12)
                .fontColor(Light.TEXT_SECONDARY)
            }
            Blank()
            if (this.page.nextLine !== undefined) {
              this.PageAction($r('app.string.mobile_files_next'), (): void => {
                if (!this.loading && this.page.nextLine !== undefined) {
                  this.onPageRequest(this.page.nextLine);
                }
              })
            }
          }
          .width('100%')
          .height(40)
        }
      }
      // The PDF editor owns the action row while choosing pages or extracting.
      if (!this.searchOnly && !this.referenceOnly && !this.page.note && !this.embeddedImage() &&
        this.pdfControlsPath !== this.page.path && this.officeFindPath !== this.page.path) {
        MobileSheetActions({ actionHeight: 44 }) {
          Row({ space: 10 }) {
            if (this.sent && this.toolsHas('share')) {
              this.ShareOriginalButton()
            }
            if (!this.fileToolsEnabled()) {
            Button() {
              Text($r('app.string.mobile_files_save_original'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(neutralText())
            }
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .enabled(this.canExportOriginal())
            .onClick((): void => { this.onSaveFile(); })
            }
            Button() {
              Text(this.sent ? $r('app.string.mobile_sent_doc_reuse') :
                this.spreadsheet() || this.office() ? $r('app.string.mobile_table_attach') : $r('app.string.mobile_files_attach'))
                .fontSize(15)
                .fontWeight(600)
                .fontColor(Color.White)
            }
            .height(44)
            .layoutWeight(1)
            .padding(0)
            .backgroundColor(this.materialSupported ? Color.Transparent : Light.ACCENT)
            .systemMaterial(actionButtonMaterial(accentTint()))
            .enabled(!this.loading && !this.attaching && !this.readOnly)
            .visibility(this.readOnly ? Visibility.None : Visibility.Visible)
            .onClick((): void => { this.onAttachFile(); })
          }.width('100%')
        }
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, bottom: 12 })
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.ReaderPage()
      }
      .width('100%')
      .height('100%')
      .translate({ x: this.fileToolsEnabled() && this.toolsOpen ? '-28%' : '0%' })
      .scale({
        x: this.fileToolsEnabled() && this.toolsOpen ? 0.96 : 1,
        y: this.fileToolsEnabled() && this.toolsOpen ? 0.96 : 1
      })
      .opacity(this.fileToolsEnabled() && this.toolsOpen ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.fileToolsEnabled() && this.toolsOpen ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)
      .enabled(!this.showingIllustration() && !(this.fileToolsEnabled() && this.toolsOpen))
      .visibility(this.showingIllustration() ? Visibility.Hidden : Visibility.Visible)
      if (this.showingIllustration()) {
        MobileHistoryImage({
          source: this.illustration,
          illustrationOnly: true,
          readOnly: this.referenceOnly || (this.readOnly && !this.allowDraftOcr),
          ocrOpen: this.picturePage === 'officeOcr',
          onOcrChange: (open: boolean): void => {
            if (this.live && this.showingIllustration()) {
              this.onPicturePage?.(open ? 'officeOcr' : 'officePicture');
            }
          },
          onInsertText: (text: string): boolean => {
            if (!this.live || this.referenceOnly || (this.readOnly && !this.allowDraftOcr) ||
              this.attaching || this.picturePage !== 'officeOcr') { return false; }
            return this.insertIllustrationText?.(text) ?? false;
          },
          onDecodeFailed: (): void => { if (this.live && this.showingIllustration()) { this.onPicturePage?.(''); } }
        })
          .width('100%').height('100%')
          .padding({ left: 14, right: 14, bottom: 12 })
          .transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ x: 24 })))
      }
      if (this.fileToolsEnabled()) {
        Column() {
          this.ToolsPage()
        }
        .width('100%')
        .height('100%')
        .translate({ x: this.toolsOpen ? '0%' : '28%' })
        .scale({
          x: this.toolsOpen ? 1 : 0.96,
          y: this.toolsOpen ? 1 : 0.96
        })
        .opacity(this.toolsOpen ? 1 : 0)
        .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
        .hitTestBehavior(this.toolsOpen ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
        .enabled(this.toolsOpen)
      }
    }
    .width('100%')
    .height('100%')
    .clip(true)
  }
}

// No session cookies, JS bridge, network or filesystem access for file previews.
// Only the rebuilt document enters the controller. Source view stays native.
@Component
struct StaticFileView {
  @Prop documentText: string = '';
  onFailure: () => void = (): void => {};
  private controller: webview.WebviewController = new webview.WebviewController();

  build() {
    Web({ src: '', controller: this.controller, incognitoMode: true })
      .width('100%').height('100%')
      .javaScriptAccess(false)
      .fileAccess(false)
      .domStorageAccess(false)
      .databaseAccess(false)
      .geolocationAccess(false)
      .multiWindowAccess(false)
      .imageAccess(this.documentText.includes('<img src="data:image/'))
      // ArkWeb also blocks inline data images with this switch off. Requests remain
      // offline through blockNetwork and the rebuilt document's data-only image CSP.
      .onlineImageAccess(this.documentText.includes('<img src="data:image/'))
      .blockNetwork(true)
      .mixedMode(MixedMode.None)
      .darkMode(WebDarkMode.Auto)
      .onShowFileSelector((): boolean => true)
      .onOverrideUrlLoading((request: WebResourceRequest): boolean => {
        return !request.getRequestUrl().startsWith('data:text/html');
      })
      .onControllerAttached((): void => {
        try {
          this.controller.loadData(encodeURIComponent(this.documentText), 'text/html', 'UTF-8');
        } catch (_err) {
          this.onFailure();
        }
      })
  }
}
