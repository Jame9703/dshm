import { util } from '@kit.ArkTS';
import { Connection, getArray, getBoolean, getNumber, getString, parseJson } from 'connection';
import type { RpcResult, StreamSink } from 'connection';
import {
  argsFor, WORKSPACE_FILES_CHANGES_ENDPOINT, WORKSPACE_FILES_SEARCH_ENDPOINT,
  WORKSPACE_FILES_STAT_ENDPOINT
} from 'dshcompat';
import { NodeKind, PreviewKind } from '../model/Workspace';
import type { FileNode, FilePreview } from '../model/Workspace';
import {
  projectWorkspaceFailure, projectWorkspaceListing, projectWorkspaceText, workspaceListEndpoint,
  workspaceListPayload, workspaceReadEndpoint, workspaceReadPayload,
  WORKSPACE_ROOT_REQUEST_PATH
} from '../model/Wire';
import type { WorkspaceBytesWire, WorkspaceListingProjection } from '../model/Wire';

const PAGE_LINES: number = 120;
const CONTEXT_LINES: number = 8;
const ATTACHMENT_PAGE_LINES: number = 1000;
const HTML_PREVIEW_MAX_BYTES: number = 48000;
const FILE_CHANGED: string = '文件已变更或无法校验路径，请刷新后重新选择。';
const BAD_LIST: string = '无法核对目录内容，请刷新后重试。';
const BAD_LINK: string = '只能定位当前会话工作区内的普通文件。';
const BAD_PAGE: string = '无法核对文件页内容，请刷新后重试。';
const BAD_DIRECTORY: string = '只能定位当前会话工作区内的目录。';
const BAD_DIRECTORY_LIST: string = '目录列表已截断，无法定位该目录。';
const SEARCH_MAX_MATCHES: number = 512;
const SEARCH_MAX_SCAN: number = 4096;
const SEARCH_QUERY_CONTROL: RegExp = /[\u0000-\u001f\u007f-\u009f]/;
/** 与 WebUI search-rules.ts 的默认排除规则保持一致；Host 负责实际排除。 */
const DEFAULT_SEARCH_EXCLUDED_PATHS: string[] = [
  '.git', '.hg', '.next', '.pnpm-store', '.svn', '.turbo', '.yarn', 'build', 'coverage', 'dist', 'node_modules',
  '.DS_Store', '.Spotlight-V100', '.Trashes', '.fseventsd', 'Thumbs.db', 'desktop.ini', '$RECYCLE.BIN',
  'System Volume Information'
];
const EXCLUSION_CONTROL: RegExp = /[\u0000-\u001f\u007f-\u009f]/;
const EXCLUSION_GLOB: RegExp = /[*?[\]{}!]/;

/** 返回一份新的默认排除项副本。 */
export function defaultWorkspaceExclusions(): string[] {
  return DEFAULT_SEARCH_EXCLUDED_PATHS.slice();
}

/**
 * 按 WebUI search-rules.ts 规则规范化一条排除路径；非法时返回空串。
 * 保留中文与内部空格，拒绝绝对路径、父级段、通配符及控制字符。
 */
export function normalizeWorkspaceExclusion(input: string): string {
  const slashed: string = input.trim().replace(/\\/g, '/');
  if (slashed.length === 0 || EXCLUSION_CONTROL.test(slashed)) { return ''; }
  const relative: string = slashed.replace(/\/{2,}/g, '/').replace(/^(?:\s|\.\/)+/, '');
  if (slashed.startsWith('/') || /^(\/|~|[A-Za-z]:)/.test(relative)) { return ''; }
  const path: string = relative.replace(/[\s/]+$/, '');
  if (path.length === 0 || EXCLUSION_GLOB.test(path)) { return ''; }
  const parts: string[] = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '.' || parts[i] === '..') { return ''; }
  }
  return path;
}

interface WorkspaceTarget {
  workspaceFileScopeId: string;
  path: string;
}

interface WorkspaceSearchRequest {
  query: string;
  excludedPaths: string[];
  includeHidden: boolean;
  respectGitignore: boolean;
}

interface WorkspaceSearchArgs {
  workspaceFileScopeId: string;
  request: WorkspaceSearchRequest;
}

/** 工作区搜索的一页结果：matches 只含主机返回的路径元数据，不含文件内容。 */
export interface WorkspaceSearchPage {
  matches: FileNode[];
  incomplete: boolean;
  truncated: boolean;
}

function searchPathHidden(path: string): boolean {
  const parts: string[] = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith('.')) { return true; }
  }
  return false;
}

function searchDeliverable(paths: string[], path: string): boolean {
  for (let i = 0; i < paths.length; i++) {
    if (paths[i] === path) { return true; }
  }
  return false;
}

interface WorkspaceFileIdentity {
  version: string;
  absolutePath: string;
  bytes: number;
}

interface WorkspaceTextPage {
  text: string;
  lines: number;
  eof: boolean;
  trailingLF: boolean;
}

/** .52 按行 join 省略页尾 LF，兼容桥保留页尾 LF。通过实际行数区分末尾空行。 */
function checkedTextPage(value: Object, offset: number, limit: number): WorkspaceTextPage {
  const text: string | undefined = getString(value, 'text');
  const lines: number = getNumber(value, 'lines') ?? -1;
  const eof: boolean | undefined = getBoolean(value, 'eof');
  if (text === undefined || getNumber(value, 'offset') !== offset || eof === undefined ||
    !Number.isSafeInteger(lines) || lines < 0 || lines > limit ||
    (lines === 0 && (!eof || text.length > 0))) { throw new Error(BAD_PAGE); }
  if (text.indexOf('\u0000') >= 0) { throw new Error(workspaceError('workspace-file/not-text')); }
  const count: number = text.split('\n').length;
  const trailingLF: boolean = count === lines + 1 && text.endsWith('\n');
  if (lines > 0 && !trailingLF && count !== lines) { throw new Error(BAD_PAGE); }
  return { text: text, lines: lines, eof: eof, trailingLF: trailingLF };
}

// .52 的 read/stat 授权可能宽于工作区。这里只接受明确工作目录下的子路径；
// 不将链接交给外部应用，也不对它重复解码、拼接 URL 或尝试其他工作区。
function normalPath(path: string): string {
  // POSIX 文件名可以含反斜杠。只在盘符路径中将其视为目录分隔符。
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\\/g, '/') : path;
}

/**
 * 与 WebUI sidebar-files 的 windowsRoot 一致：盘符加任一分隔符，或以双分隔符开头的 UNC。
 * Windows 宿主对这些根忽略大小写；路径其余部分仍按 Host 列表返回的拼写核对。
 */
export function windowsWorkspaceRoot(root: string): boolean {
  const path: string = root.replace(/\\/g, '/');
  return /^[A-Za-z]:\//.test(path) || path.startsWith('//');
}

/**
 * 绝对路径位于工作区根之下的部分，等价 WebUI workspace-path 的 relativePathUnder：
 * 根支持正反斜杠并去掉尾部多余分隔符；Windows 根前缀忽略大小写，POSIX 根逐字匹配。
 * 返回空串表示路径正是根本身；不在根下返回 undefined。子路径不做任何改写。
 */
export function workspacePathUnder(root: string, path: string): string | undefined {
  if (!root) { return undefined; }
  const trimmed: string = root.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!trimmed) { return undefined; }
  const prefix: string = trimmed + '/';
  if (path.length < prefix.length) { return undefined; }
  const head: string = path.substring(0, prefix.length);
  const under: boolean = windowsWorkspaceRoot(prefix) ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
  return under ? path.substring(prefix.length) : undefined;
}

/** Host 声明的绝对路径是否就是该相对路径：Windows 根按宿主语义忽略大小写，POSIX 根精确匹配。 */
function sameWorkspacePath(root: string, absolutePath: string, relative: string): boolean {
  const under: string | undefined = workspacePathUnder(root, normalPath(absolutePath));
  if (under === undefined) { return false; }
  return windowsWorkspaceRoot(root) ? under.toLowerCase() === relative.toLowerCase() : under === relative;
}

function safeRelative(path: string): boolean {
  if (!path || path.length > 4096 || path === '~' || path.startsWith('~/')
    || /[\\:?*\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(path)) {
    return false;
  }
  for (const part of path.split('/')) {
    if (!part || part === '.' || part === '..' || part.trim() !== part || part.endsWith('.')) { return false; }
  }
  return true;
}

/** 工作区内的规范相对路径；仅接受已校验的工作区子路径，不做解码或路径归一化。 */
export function workspaceRelativePath(path: string): boolean {
  return safeRelative(path);
}

/** 只按完整魔数识别安全栅格图片；SVG、文本及其他格式一律返回空串。 */
function rasterImageMime(raw: Uint8Array): string {
  const n: number = raw.length;
  if (n >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47 &&
    raw[4] === 0x0d && raw[5] === 0x0a && raw[6] === 0x1a && raw[7] === 0x0a) { return 'png'; }
  if (n >= 3 && raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) { return 'jpeg'; }
  if (n >= 6 && raw[0] === 0x47 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x38 &&
    (raw[4] === 0x37 || raw[4] === 0x39) && raw[5] === 0x61) { return 'gif'; }
  if (n >= 12 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46 &&
    raw[8] === 0x57 && raw[9] === 0x45 && raw[10] === 0x42 && raw[11] === 0x50) { return 'webp'; }
  return '';
}

export function workspaceRoot(path: string): string {
  const root: string = normalPath(path).replace(/\/+$/, '');
  // 未知根、盘符根、网络共享和非绝对路径均不参与链接定位。
  const suffix: string = root.startsWith('/') ? root.substring(1) :
    (/^[A-Za-z]:\//.test(root) ? root.substring(3) : '');
  return safeRelative(suffix) ? root : '';
}

function relativeFile(input: string, root: string): string {
  if (!root || !input || input.length > 4096 || /%[0-9a-f]{2}/i.test(input)) { return ''; }
  let path: string = normalPath(input);
  const under: string | undefined = workspacePathUnder(root, path);
  if (under !== undefined) {
    path = under;
  } else if (path.startsWith('./')) {
    path = path.substring(2);
  }
  return safeRelative(path) ? path : '';
}

/**
 * 只核对工作区提及目标是否存在：只读调用 workspaceFiles/stat 元数据，不读取内容、不列目录、不改树。
 * 文件按 stat 同一规则校验绝对路径与版本；目录仅认 typed 错误及其 details.kind=directory 证据。
 */
export async function workspaceMentionExists(conn: Connection, scope: string, root: string,
  path: string, folder: boolean): Promise<boolean> {
  try {
    const checkedRoot: string = workspaceRoot(root);
    if (!scope || !checkedRoot || checkedRoot !== root || !safeRelative(path)) { return false; }
    const target: WorkspaceTarget = { workspaceFileScopeId: scope, path: path };
    const args: Object | undefined = argsFor(WORKSPACE_FILES_STAT_ENDPOINT, target);
    if (args === undefined) { return false; }
    const result: RpcResult = await conn.call(WORKSPACE_FILES_STAT_ENDPOINT, args);
    if (result.ok) {
      if (folder || result.value === undefined || result.value === null) { return false; }
      const version: string = getString(result.value, 'version') ?? '';
      const absolutePath: string = getString(result.value, 'absolutePath') ?? '';
      return version.length > 0 && sameWorkspacePath(checkedRoot, absolutePath, path);
    }
    const code: string = result.error?.code ?? '';
    if (!folder || code !== 'workspace-file/not-regular-file') { return false; }
    // 本地 RPC 在 Envelope 中把 error.details 对象序列化为字符串存入 RemoteFailure.details。
    const rawDetails: string = result.error?.details ?? '';
    const details: Object | undefined = parseJson(rawDetails);
    return getString(details, 'kind') === 'directory';
  } catch (_err) {
    return false;
  }
}

function findNode(nodes: FileNode[], path: string): FileNode | undefined {
  for (const node of nodes) {
    if (node.path === path) { return node; }
    if (node.loaded && path.startsWith(node.path + '/')) {
      return findNode(node.children, path);
    }
  }
  return undefined;
}

/** 只替换变化目录及其祖先，其他兄弟节点可继续接收各自的在途列表。 */
function setChildren(nodes: FileNode[], path: string, children: FileNode[] | undefined): FileNode[] {
  const out: FileNode[] = nodes.slice();
  for (let i = 0; i < nodes.length; i++) {
    const node: FileNode = nodes[i];
    if (node.path !== path && !path.startsWith(node.path + '/')) { continue; }
    const nested: FileNode[] = node.path === path ? children ?? [] : setChildren(node.children, path, children);
    out[i] = {
      name: node.name, path: node.path, kind: node.kind, size: node.size, modifiedAt: node.modifiedAt,
      loaded: node.path === path ? children !== undefined : node.loaded,
      children: nested, deliverable: node.deliverable
    };
    break;
  }
  return out;
}

function workspaceError(code: string): string {
  if (code === 'workspace-file/not-text') { return '该文件不是可预览的 UTF-8 文本。'; }
  if (code === 'workspace-file/too-large' || code === 'WORKSPACE_TOO_LARGE') { return '文件内容超出主机读取上限。'; }
  if (code === 'workspace-file/not-found') { return '文件不存在或已被移动。'; }
  if (code === 'workspace-file/not-regular-file' || code === 'workspace-file/outside-workspace' ||
    code === 'WORKSPACE_PATH_DENIED') { return BAD_LINK; }
  return '主机未能读取工作区，请检查连接和文件权限。';
}

interface DirectoryWatch {
  cancel?: () => void;
  timer: number;
  attempts: number;
}

/** 一次浏览只属于一个主机和会话。模型链接只能定位，预览和附件需要另一次明确的用户操作。 */
export class WorkspaceFileBrowser {
  readonly scope: string;
  readonly root: string;
  nodes: FileNode[] = [];
  truncated: boolean = false;
  focus: string = '';
  preview: FilePreview | undefined = undefined;
  error: string = '';
  private previewVersion: string = '';
  private treeRead: number = 0;
  private previewRead: number = 0;
  private searchRead: number = 0;
  private listing: boolean = false;
  private locating: boolean = false;
  private reading: boolean = false;
  private attaching: boolean = false;
  private branches: Map<string, number> = new Map<string, number>();
  private branchSerial: number = 0;
  private changed: boolean = false;
  private disposed: boolean = false;
  private cancelPreviewWatch?: () => void;
  private directoryWatches: Map<string, DirectoryWatch> = new Map<string, DirectoryWatch>();
  private conn: Connection;
  private current: () => boolean;
  private notify: () => void;
  private marks: () => string[];
  private readonly tablePreview: boolean;

  constructor(conn: Connection, scope: string, root: string, current: () => boolean,
    notify: () => void, marks: () => string[], tablePreview: boolean = false) {
    this.tablePreview = tablePreview;
    this.conn = conn;
    this.scope = scope;
    this.root = root;
    this.current = current;
    this.notify = notify;
    this.marks = marks;
  }

  valid(): boolean {
    return !this.disposed && this.current();
  }

  loading(): boolean {
    return this.listing || this.reading || this.attaching || this.branches.size > 0;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelPreviewWatch?.();
    this.stopDirectoryWatches();
  }

  private stopDirectoryWatches(): void {
    // Invalidate the old owner before close can deliver a synchronous onEnd.
    const previous = this.directoryWatches;
    this.directoryWatches = new Map<string, DirectoryWatch>();
    previous.forEach((watch: DirectoryWatch): void => {
      if (watch.timer >= 0) { clearTimeout(watch.timer); }
      watch.cancel?.();
    });
  }

  // A new carrier can arrive after all bounded stream retries have expired.
  // Keep the actual tree, file preview and focus; publish coalesces in-flight reads.
  resumeDirectoryWatches(): void {
    if (!this.valid()) { return; }
    this.stopDirectoryWatches();
    this.syncDirectoryWatches();
    this.changed = true;
    this.publish();
  }

  private publish(): void {
    if (!this.valid()) { return; }
    this.notify();
    if (this.changed && !this.loading()) {
      this.changed = false;
      this.refresh();
    }
  }

  // Host watches only immediate children. Subscribe once per expanded directory.
  private syncDirectoryWatches(): void {
    if (!this.valid()) { return; }
    const visible = new Set<string>();
    visible.add(WORKSPACE_ROOT_REQUEST_PATH);
    const pending = this.nodes.slice();
    while (pending.length) {
      const node = pending.pop();
      if (!node || node.kind !== NodeKind.DIRECTORY || !node.loaded || !safeRelative(node.path)) { continue; }
      visible.add(node.path);
      for (const child of node.children) { pending.push(child); }
    }
    this.directoryWatches.forEach((watch: DirectoryWatch, path: string): void => {
      if (visible.has(path)) { return; }
      this.directoryWatches.delete(path);
      if (watch.timer >= 0) { clearTimeout(watch.timer); }
      watch.cancel?.();
    });
    visible.forEach((path: string): void => { this.openFilesStream(path); });
  }

  private openFilesStream(path: string = WORKSPACE_ROOT_REQUEST_PATH, attempts: number = 0): void {
    if (!this.valid() || this.directoryWatches.has(path)) { return; }
    const target: WorkspaceTarget = { workspaceFileScopeId: this.scope, path: path };
    const args: Object | undefined = argsFor(WORKSPACE_FILES_CHANGES_ENDPOINT, target);
    if (args === undefined) { return; }
    const watch: DirectoryWatch = { timer: -1, attempts: attempts };
    this.directoryWatches.set(path, watch);
    let ended = false;
    let ready = false;
    const current = (): boolean => this.valid() && this.directoryWatches.get(path) === watch;
    const finish = (code: string): void => {
      if (ended || !current()) { return; }
      ended = true;
      watch.cancel = undefined;
      if (code === 'workspace-file/watch-unsupported' || code === 'workspace-file/outside-workspace' ||
        code === 'workspace-file/permission-denied' || watch.attempts >= 4) {
        this.directoryWatches.delete(path);
        return;
      }
      watch.timer = setTimeout((): void => {
        watch.timer = -1;
        if (!current()) { return; }
        this.directoryWatches.delete(path);
        this.openFilesStream(path, watch.attempts + 1);
      }, 750 * Math.pow(2, watch.attempts));
    };
    const sink: StreamSink = {
      onItem: (frame: Object): void => {
        if (ended || !current()) { return; }
        const kind = getString(frame, 'kind');
        if (kind === 'ready') {
          if (ready) { return; }
          ready = true;
          // Cover changes between listing a branch and watching it, or during a disconnection.
          if (attempts === 0 && path === WORKSPACE_ROOT_REQUEST_PATH) { return; }
        } else if (kind === 'change') {
          watch.attempts = 0;
        } else { return; }
        this.changed = true;
        this.publish();
      },
      onError: (code: string, _message: string): void => { finish(code); },
      onEnd: (): void => { finish(''); }
    };
    try {
      const cancel = this.conn.openStream(WORKSPACE_FILES_CHANGES_ENDPOINT, args, sink);
      if (!cancel) { finish(''); }
      else if (ended || !current()) { cancel(); }
      else { watch.cancel = cancel; }
    } catch (_err) { finish(''); }
  }

  private async request(endpoint: string, args: Object | undefined): Promise<Object> {
    if (!this.valid() || args === undefined) { throw new Error(workspaceError('')); }
    const result: RpcResult = await this.conn.call(endpoint, args);
    if (!result.ok || result.value === undefined || result.value === null) {
      throw new Error(workspaceError(result.error?.code ?? ''));
    }
    return result.value;
  }

  private async list(path: string): Promise<WorkspaceListingProjection> {
    const target: string = path || WORKSPACE_ROOT_REQUEST_PATH;
    const value: Object = await this.request(workspaceListEndpoint(), workspaceListPayload(this.scope, target));
    const actual: string | undefined = getString(value, 'path');
    // .52 返回根目录 ''，兼容桥保留请求中的 '.'。
    if ((actual !== path && actual !== target) || getArray(value, 'entries') === undefined) {
      throw new Error(BAD_LIST);
    }
    return projectWorkspaceListing(value, path, this.marks());
  }

  /**
   * 只调用 workspaceFiles/search 获取路径匹配，不读文件内容、不记录查询。
   * 旧搜索、已失效实例或畸形回包返回 undefined；结果最多 512 项并去重。
   */
  async search(query: string, includeHidden: boolean,
    respectGitignore: boolean, excludedPaths?: string[]): Promise<WorkspaceSearchPage | undefined> {
    if (!this.valid() || this.scope.length === 0) { return undefined; }
    const serial: number = ++this.searchRead;
    const needle: string = query.trim();
    if (needle.length === 0 || needle.length > 4096 || SEARCH_QUERY_CONTROL.test(needle)) { return undefined; }
    try {
      const exclusions: string[] = excludedPaths === undefined ?
        defaultWorkspaceExclusions() : excludedPaths.slice();
      const request: WorkspaceSearchRequest = {
        query: needle,
        excludedPaths: exclusions,
        includeHidden: includeHidden,
        respectGitignore: respectGitignore
      };
      const body: WorkspaceSearchArgs = { workspaceFileScopeId: this.scope, request: request };
      const args: Object | undefined = argsFor(WORKSPACE_FILES_SEARCH_ENDPOINT, body);
      if (args === undefined) { return undefined; }
      const result: RpcResult = await this.conn.call(WORKSPACE_FILES_SEARCH_ENDPOINT, args);
      if (!this.valid() || serial !== this.searchRead) { return undefined; }
      if (!result.ok || result.value === undefined || result.value === null) { return undefined; }
      const value: Object = result.value;
      const rawMatches: Object[] | undefined = getArray(value, 'matches');
      const hostTruncated: boolean | undefined = getBoolean(value, 'truncated');
      const incomplete: boolean | undefined = getBoolean(value, 'incomplete');
      if (rawMatches === undefined || hostTruncated === undefined || incomplete === undefined) {
        return undefined;
      }
      const matches: FileNode[] = [];
      const seen: Set<string> = new Set<string>();
      const deliverables: string[] = this.marks();
      let truncated: boolean = hostTruncated;
      const scanLimit: number = rawMatches.length > SEARCH_MAX_SCAN ? SEARCH_MAX_SCAN : rawMatches.length;
      if (rawMatches.length > scanLimit) { truncated = true; }
      for (let i = 0; i < scanLimit; i++) {
        const item: Object | undefined = rawMatches[i];
        const path: string | undefined = getString(item, 'path');
        const type: string | undefined = getString(item, 'type');
        if (path === undefined || (type !== 'file' && type !== 'directory') || !safeRelative(path)) {
          continue;
        }
        if (!includeHidden && searchPathHidden(path)) { continue; }
        if (seen.has(path)) { continue; }
        if (matches.length >= SEARCH_MAX_MATCHES) { truncated = true; break; }
        seen.add(path);
        const slash: number = path.lastIndexOf('/');
        const name: string = slash < 0 ? path : path.substring(slash + 1);
        const children: FileNode[] = [];
        matches.push({
          name: name,
          path: path,
          kind: type === 'directory' ? NodeKind.DIRECTORY : NodeKind.FILE,
          size: 0,
          modifiedAt: 0,
          loaded: false,
          children: children,
          deliverable: searchDeliverable(deliverables, path)
        });
      }
      if (!this.valid() || serial !== this.searchRead) { return undefined; }
      return { matches: matches, incomplete: incomplete, truncated: truncated };
    } catch (_err) {
      return undefined;
    }
  }

  /** 手动及变更流刷新保留已展开的目录。新树构造完成再一次发布。 */
  async refresh(): Promise<void> {
    if (!this.valid()) { return; }
    const serial: number = ++this.treeRead;
    this.branches.clear();
    this.listing = true;
    this.locating = false;
    this.error = '';
    this.notify();
    try {
      this.openFilesStream();
      const root: WorkspaceListingProjection = await this.list('');
      const pending: FileNode[] = root.nodes.slice();
      for (let i = 0; i < pending.length; i++) {
        if (!this.valid() || serial !== this.treeRead) { return; }
        const node: FileNode = pending[i];
        if (node.kind !== NodeKind.DIRECTORY || !findNode(this.nodes, node.path)?.loaded) { continue; }
        const child: WorkspaceListingProjection = await this.list(node.path);
        node.children = child.nodes;
        node.loaded = true;
        root.truncated = root.truncated || child.truncated;
        for (const item of child.nodes) { pending.push(item); }
      }
      if (!this.valid() || serial !== this.treeRead) { return; }
      this.nodes = root.nodes;
      this.syncDirectoryWatches();
      this.truncated = root.truncated;
      if (this.focus && !findNode(this.nodes, this.focus)) { this.focus = ''; }
    } catch (err) {
      if (this.valid() && serial === this.treeRead) {
        this.error = err instanceof Error ? err.message : BAD_LIST;
      }
    } finally {
      if (this.valid() && serial === this.treeRead) {
        this.listing = false;
        this.publish();
      }
    }
  }

  async toggle(path: string): Promise<void> {
    if (!this.valid() || this.listing) { return; }
    const node: FileNode | undefined = findNode(this.nodes, path);
    if (node === undefined || node.kind !== NodeKind.DIRECTORY || !safeRelative(path)) { return; }
    if (this.branches.delete(path)) { this.publish(); return; }
    this.error = '';
    if (node.loaded) {
      this.nodes = setChildren(this.nodes, path, undefined);
      this.syncDirectoryWatches();
      this.publish();
      return;
    }
    const serial: number = ++this.branchSerial;
    this.branches.set(path, serial);
    this.notify();
    try {
      const listing: WorkspaceListingProjection = await this.list(path);
      if (!this.valid() || this.branches.get(path) !== serial || findNode(this.nodes, path) !== node) { return; }
      this.nodes = setChildren(this.nodes, path, listing.nodes);
      this.syncDirectoryWatches();
      this.truncated = this.truncated || listing.truncated;
    } catch (err) {
      if (this.valid() && this.branches.get(path) === serial && findNode(this.nodes, path) === node) {
        this.error = err instanceof Error ? err.message : BAD_LIST;
      }
    } finally {
      if (this.valid() && this.branches.get(path) === serial) {
        this.branches.delete(path);
        this.publish();
      }
    }
  }

  private async stat(path: string): Promise<WorkspaceFileIdentity> {
    if (!this.root || !safeRelative(path)) { throw new Error(BAD_LINK); }
    const target: WorkspaceTarget = { workspaceFileScopeId: this.scope, path: path };
    const value: Object = await this.request(WORKSPACE_FILES_STAT_ENDPOINT, argsFor(WORKSPACE_FILES_STAT_ENDPOINT, target));
    const version: string = getString(value, 'version') ?? '';
    const absolutePath: string = getString(value, 'absolutePath') ?? '';
    // 只信任 Host 声明的已解析路径。路径改写、外指目录和缺失身份均拒绝。
    // 两个 RPC 之间不具备文件系统原子性，读取后还要复核身份，不能把 stat 当授权令牌。
    if (!version || !sameWorkspacePath(this.root, absolutePath, path)) { throw new Error(BAD_LINK); }
    return { version: version, absolutePath: absolutePath, bytes: getNumber(value, 'bytes') ?? -1 };
  }

  private checkIdentity(value: Object, expected: WorkspaceFileIdentity): void {
    const bytes: number | undefined = getNumber(value, 'bytes');
    if (getString(value, 'absolutePath') !== expected.absolutePath || getString(value, 'version') !== expected.version ||
      (expected.bytes >= 0 && bytes !== undefined && bytes !== expected.bytes)) {
      throw new Error(FILE_CHANGED);
    }
  }

  async locate(input: string, directory: boolean = false): Promise<boolean> {
    if (!this.valid()) { return false; }
    const requested: string = relativeFile(input, this.root);
    const serial: number = ++this.treeRead;
    this.branches.clear();
    this.previewRead++;
    this.preview = undefined;
    this.reading = false;
    this.locating = true;
    this.listing = true;
    this.focus = '';
    this.error = '';
    this.notify();
    try {
      if (!requested) { throw new Error(directory ? BAD_DIRECTORY : BAD_LINK); }
      // 目录定位不调用文件 stat；逐层 list 确认并展开目标目录。
      if (!directory) {
        await this.stat(requested);
        if (!this.valid() || serial !== this.treeRead) { return false; }
      }
      this.openFilesStream();
      const root: WorkspaceListingProjection = await this.list('');
      if (!this.valid() || serial !== this.treeRead) { return false; }
      let level: FileNode[] = root.nodes;
      const parts: string[] = requested.split('/');
      // Windows 根按宿主语义忽略名称大小写，但仍以 Host 列表返回的拼写作为规范路径。
      const caseless: boolean = windowsWorkspaceRoot(this.root);
      let expected: string = '';
      let canonical: string = '';
      for (let i = 0; i < parts.length; i++) {
        if (!this.valid() || serial !== this.treeRead) { return false; }
        const part: string = parts[i];
        expected = canonical.length === 0 ? part : canonical + '/' + part;
        const wantDirectory: boolean = i !== parts.length - 1 || directory;
        const typed: FileNode | undefined = level.find((candidate: FileNode): boolean => candidate.name === part &&
          candidate.kind === (wantDirectory ? NodeKind.DIRECTORY : NodeKind.FILE));
        const node: FileNode | undefined = typed ?? (caseless ? level.find((candidate: FileNode): boolean =>
          candidate.name.toLowerCase() === part.toLowerCase() &&
          candidate.kind === (wantDirectory ? NodeKind.DIRECTORY : NodeKind.FILE)) : undefined);
        const samePath: boolean = node !== undefined &&
          (caseless ? node.path.toLowerCase() === expected.toLowerCase() : node.path === expected);
        if (node === undefined || !samePath) {
          const truncated: string = directory ? BAD_DIRECTORY_LIST : '目录列表已截断，无法定位该文件。';
          const invalid: string = directory ? BAD_DIRECTORY : BAD_LINK;
          throw new Error(root.truncated ? truncated : invalid);
        }
        canonical = node.path;
        if (wantDirectory) {
          const child: WorkspaceListingProjection = await this.list(node.path);
          if (!this.valid() || serial !== this.treeRead) { return false; }
          node.loaded = true;
          node.children = child.nodes;
          root.truncated = root.truncated || child.truncated;
          level = child.nodes;
        }
      }
      if (!this.valid() || serial !== this.treeRead) { return false; }
      this.nodes = root.nodes;
      this.syncDirectoryWatches();
      this.focus = canonical;
      this.truncated = root.truncated;
      return true;
    } catch (err) {
      if (this.valid() && serial === this.treeRead) {
        this.error = err instanceof Error ? err.message : (directory ? BAD_DIRECTORY : BAD_LINK);
      }
      return false;
    } finally {
      if (this.valid() && serial === this.treeRead) {
        this.locating = false;
        this.listing = false;
        this.publish();
      }
    }
  }

  // A directory change only relists nodes. A mounted reader can also follow its exact file.
  watchPreview(page: FilePreview, changed: () => void): (() => void) | undefined {
    if (!this.valid() || this.preview !== page || page.note || !this.previewVersion ||
      !this.listed(page.path, page.name)) { return undefined; }
    const target: WorkspaceTarget = { workspaceFileScopeId: this.scope, path: page.path };
    const args = argsFor(WORKSPACE_FILES_CHANGES_ENDPOINT, target);
    if (!args) { return undefined; }
    this.cancelPreviewWatch?.();
    let active = true;
    let fallback = false;
    let checking = false;
    let dirty = false;
    let timer = -1;
    let unsubscribe: (() => void) | undefined = undefined;
    const current = (): boolean => active && this.valid() && this.preview === page;
    const cancel = (): void => {
      if (!active) { return; }
      active = false;
      if (timer >= 0) { clearTimeout(timer); }
      if (this.cancelPreviewWatch === cancel) { this.cancelPreviewWatch = undefined; }
      unsubscribe?.();
    };
    this.cancelPreviewWatch = cancel;
    // Always re-stat the original relative path. Never follow a path supplied by an event.
    const check = async (): Promise<void> => {
      timer = -1;
      if (!current()) { cancel(); return; }
      if (checking) { dirty = true; return; }
      checking = true;
      dirty = false;
      try {
        const identity = await this.stat(page.path);
        if (current() && identity.bytes >= 0 &&
          (identity.version !== this.previewVersion || identity.bytes !== page.size)) {
          cancel();
          changed();
          return;
        }
      } catch (_err) {
        // A rename can temporarily remove the target. Keep the readable snapshot.
      } finally {
        checking = false;
        if (current() && timer < 0 && (dirty || fallback)) {
          timer = setTimeout((): void => { check(); }, dirty ? 350 : 5000);
        }
      }
    };
    const schedule = (): void => {
      if (!current()) { cancel(); return; }
      if (timer >= 0) { clearTimeout(timer); }
      timer = setTimeout((): void => { check(); }, 350);
    };
    const unavailable = (): void => {
      if (!active || fallback) { return; }
      fallback = true;
      schedule();
    };
    const sink: StreamSink = {
      onItem: (frame: Object): void => {
        const kind = getString(frame, 'kind');
        if (kind === 'ready' || kind === 'change') { schedule(); }
      },
      onError: (_code: string, _message: string): void => { unavailable(); },
      onEnd: unavailable
    };
    unsubscribe = this.conn.openStream(WORKSPACE_FILES_CHANGES_ENDPOINT, args, sink);
    if (!unsubscribe) { unavailable(); }
    return cancel;
  }

  close(): void {
    this.cancelPreviewWatch?.();
    this.previewRead++;
    this.reading = false;
    this.preview = undefined;
    this.previewVersion = '';
    this.error = '';
    if (this.locating) {
      this.treeRead++;
      this.locating = false;
      this.listing = false;
    }
    this.publish();
  }

  private listed(path: string, name: string): boolean {
    const node: FileNode | undefined = findNode(this.nodes, path);
    return node !== undefined && node.kind === NodeKind.FILE && node.name === name;
  }

  /** 链接定位不会调用此方法。翻页只接受当前页明确给出的目标，换文件或版本后需重新选择。 */
  async open(path: string, name: string, line: number, paging: boolean, reload?: FilePreview): Promise<void> {
    if (!this.valid() || this.locating) { return; }
    if (reload && (this.preview !== reload || reload.path !== path || reload.name !== name ||
      this.loading() || paging || line !== 1)) { return; }
    const serial: number = ++this.previewRead;
    const current: FilePreview | undefined = this.preview;
    let delimited: WorkspaceFileIdentity | undefined = undefined;
    this.error = '';
    this.reading = true;
    this.notify();
    try {
      if (!this.listed(path, name) || !Number.isSafeInteger(line) || line < 1 ||
        line > Number.MAX_SAFE_INTEGER - PAGE_LINES) { throw new Error(BAD_LINK); }
      let offset: number = reload?.startLine ?? Math.max(1, line - CONTEXT_LINES);
      let limit: number = PAGE_LINES;
      if (paging) {
        if (current === undefined || current.path !== path || current.startLine === undefined ||
          (current.nextLine !== line && current.previousLine !== line)) { throw new Error(BAD_PAGE); }
        offset = line;
        if (offset < current.startLine) { limit = current.startLine - offset; }
      }
      const expected: WorkspaceFileIdentity = await this.stat(path);
      if (!this.valid() || serial !== this.previewRead) { return; }
      if ((paging && expected.version !== this.previewVersion) || !this.listed(path, name)) {
        throw new Error(FILE_CHANGED);
      }
      // 手机首次打开完整小 HTML 时与附件同样按 1000 行读取首屏，避免 121–1000 行文档被截断而退回源码。
      if (this.tablePreview && !paging && line === 1 && /\.html?$/i.test(name) &&
        expected.bytes > 0 && expected.bytes <= HTML_PREVIEW_MAX_BYTES) {
        limit = ATTACHMENT_PAGE_LINES;
      }
      // Preserve the paged raw reader for UTF-8. A BOM-encoded table can fail the
      // Host text check; only offer the byte reader after stat and scope checks.
      if (this.tablePreview && !paging && line === 1 && /\.(csv|tsv)$/i.test(name) &&
        expected.bytes > 0 && expected.bytes <= 16 * 1024 * 1024) {
        delimited = expected;
      }
      const raster = /\.(png|jpe?g|webp|gif)$/i.test(name);
      if (!paging && line === 1 && (raster || /\.(pdf|docx?|xlsx?|pptx?|zip|gz|7z|bin|mp[34]|wav|apk|hap)$/i.test(name))) {
        if (expected.bytes <= 0 || expected.bytes > 16 * 1024 * 1024) { throw new Error(BAD_PAGE); }
        const binary: FilePreview = { path: path, name: name, kind: PreviewKind.BINARY, text: '',
          size: expected.bytes, language: '', note: '', truncated: false };
        if (raster) {
          const raw = await this.readOriginal(path, name, expected, serial);
          if (!raw) { throw new Error(FILE_CHANGED); }
          let mime: string = '';
          if (raw[0] === 0xff && raw[1] === 0xd8 && raw[2] === 0xff) { mime = 'jpeg'; }
          if (raw[0] === 137 && raw[1] === 80 && raw[2] === 78 && raw[3] === 71) { mime = 'png'; }
          if (raw[0] === 71 && raw[1] === 73 && raw[2] === 70 && raw[3] === 56) { mime = 'gif'; }
          if (raw[0] === 82 && raw[1] === 73 && raw[2] === 70 && raw[3] === 70 &&
            raw[8] === 87 && raw[9] === 69 && raw[10] === 66 && raw[11] === 80) { mime = 'webp'; }
          if (mime) {
            const data = await new util.Base64Helper().encodeToString(raw);
            if (!this.valid() || serial !== this.previewRead) { return; }
            binary.imageSource = 'data:image/' + mime + ';base64,' + data;
            binary.kind = PreviewKind.IMAGE;
          }
        }
        this.previewVersion = expected.version;
        this.preview = binary;
        return;
      }
      let value: Object = await this.request(workspaceReadEndpoint(), workspaceReadPayload(this.scope, path, limit, offset));
      if (!this.valid() || serial !== this.previewRead) { return; }
      this.checkIdentity(value, expected);
      let page: WorkspaceTextPage = checkedTextPage(value, offset, limit);
      // A rewritten file may end before the previous viewport. Retry once, under the same identity.
      if (reload && offset > 1 && page.eof && page.lines === 0) {
        offset = 1;
        value = await this.request(workspaceReadEndpoint(), workspaceReadPayload(this.scope, path, limit, offset));
        if (!this.valid() || serial !== this.previewRead) { return; }
        this.checkIdentity(value, expected);
        page = checkedTextPage(value, offset, limit);
      }
      const preview: FilePreview = projectWorkspaceText(value, path, name, 0);
      const lines: number = page.lines;
      const eof: boolean = page.eof;
      if (page.trailingLF) {
        preview.text = preview.text.substring(0, preview.text.length - 1);
      }
      if (line > 1 && line >= offset + lines) { throw new Error('指定行已超出文件范围。'); }
      if (expected.bytes >= 0) { preview.size = expected.bytes; }
      preview.startLine = offset;
      if (offset > 1) { preview.previousLine = Math.max(1, offset - PAGE_LINES); }
      if (!eof) { preview.nextLine = offset + lines; }
      if (!paging && line > 1) { preview.focusLine = line; }
      preview.truncated = !eof || offset > 1;
      this.previewVersion = expected.version;
      this.preview = preview;
    } catch (err) {
      if (this.valid() && serial === this.previewRead) {
        const note: string = err instanceof Error ? err.message : BAD_PAGE;
        if (delimited && this.listed(path, name) && (note === workspaceError('workspace-file/not-text') ||
          note === workspaceError('workspace-file/too-large'))) {
          this.previewVersion = delimited.version;
          this.preview = { path: path, name: name, kind: PreviewKind.BINARY, text: '',
            size: delimited.bytes, language: '', note: '', truncated: false };
          return;
        }
        this.error = note;
        this.preview = projectWorkspaceFailure(path, name, note);
      }
    } finally {
      if (this.valid() && serial === this.previewRead) {
        this.reading = false;
        this.publish();
      }
    }
  }

  private async readOriginal(path: string, name: string, expected: WorkspaceFileIdentity,
    serial: number): Promise<Uint8Array | undefined> {
    if (!this.valid() || serial !== this.previewRead || !this.listed(path, name)) { return undefined; }
    const data = await this.conn.workspaceBytes(this.scope, path, expected.absolutePath, expected.version, expected.bytes);
    if (!data || data.byteLength !== expected.bytes || !this.valid() || serial !== this.previewRead) { return undefined; }
    const finalStat = await this.stat(path);
    if (!this.valid() || serial !== this.previewRead || !this.listed(path, name) ||
      finalStat.version !== expected.version || finalStat.bytes !== data.byteLength ||
      finalStat.absolutePath !== expected.absolutePath) { return undefined; }
    return data;
  }

  /**
   * 只读读取已 stat 与读取后复核的工作区栅格图片，返回受限的 data URI。
   * 不修改目录树、预览、监听、阅读状态、草稿或订阅；与浏览实例的现有读取状态互不影响。
   */
  async readPictureDataUri(path: string, maxBytes: number): Promise<string> {
    try {
      if (!this.valid() || !this.scope || !this.root || !safeRelative(path) ||
        !Number.isSafeInteger(maxBytes) || maxBytes <= 0) { return ''; }
      const expected: WorkspaceFileIdentity = await this.stat(path);
      if (!this.valid() || !Number.isSafeInteger(expected.bytes) || expected.bytes <= 0 ||
        expected.bytes > maxBytes) { return ''; }
      const data: Uint8Array | undefined = await this.conn.workspaceBytes(this.scope, path,
        expected.absolutePath, expected.version, expected.bytes);
      if (data === undefined || !this.valid() || !Number.isSafeInteger(data.byteLength) ||
        data.byteLength <= 0 || data.byteLength > maxBytes || data.byteLength !== expected.bytes) { return ''; }
      const mime: string = rasterImageMime(data);
      if (!mime) { return ''; }
      const finalStat: WorkspaceFileIdentity = await this.stat(path);
      if (!this.valid() || !finalStat.version || finalStat.version !== expected.version ||
        finalStat.bytes !== expected.bytes || finalStat.absolutePath !== expected.absolutePath) { return ''; }
      const encoded: string = await new util.Base64Helper().encodeToString(data);
      if (!this.valid() || encoded.length === 0) { return ''; }
      return 'data:image/' + mime + ';base64,' + encoded;
    } catch (err) {
      return '';
    }
  }

  /** 只接受已在文件树中打开的 Office 原件。版本来自当前预览，不接受界面构造的绝对路径。 */
  async officePath(page: FilePreview): Promise<string> {
    const serial = this.previewRead;
    const current = (): boolean => this.valid() && serial === this.previewRead && this.preview === page &&
      !this.reading && !this.attaching && this.listed(page.path, page.name);
    if (page.kind !== PreviewKind.BINARY || page.note || !/\.(docx|pptx|xlsx)$/i.test(page.name) ||
      page.size <= 0 || page.size > 16 * 1024 * 1024 || !current()) { return ''; }
    const identity = await this.stat(page.path);
    if (!current() || !identity.version || identity.version !== this.previewVersion ||
      identity.bytes !== page.size || identity.absolutePath !== this.root + '/' + page.path) { return ''; }
    return identity.absolutePath;
  }

  async original(page: FilePreview): Promise<Uint8Array | undefined> {
    if (page !== this.preview || page.note || !this.valid() || this.reading || this.attaching ||
      !this.listed(page.path, page.name)) { return undefined; }
    const serial = this.previewRead;
    const expected = await this.stat(page.path);
    if (page !== this.preview || expected.version !== this.previewVersion || expected.bytes !== page.size) {
      return undefined;
    }
    return this.readOriginal(page.path, page.name, expected, serial);
  }

  async attachment(path: string, name: string, maxBytes: number): Promise<WorkspaceBytesWire | undefined> {
    if (!this.valid() || !this.listed(path, name) || this.attaching || this.reading) { return undefined; }
    const serial: number = this.previewRead;
    this.attaching = true;
    this.notify();
    try {
      const expected: WorkspaceFileIdentity = await this.stat(path);
      if (!this.valid() || serial !== this.previewRead || !Number.isSafeInteger(expected.bytes)
        || expected.bytes <= 0 || expected.bytes > maxBytes ||
        (this.preview?.path === path && this.previewVersion !== expected.version)) { return undefined; }
      if (this.preview?.kind === PreviewKind.BINARY || this.preview?.kind === PreviewKind.IMAGE) {
        const raw = await this.readOriginal(path, name, expected, serial);
        if (!raw) { return undefined; }
        const encoded = await new util.Base64Helper().encodeToString(raw);
        if (!this.valid() || serial !== this.previewRead || !this.listed(path, name)) { return undefined; }
        return { absolutePath: expected.absolutePath, version: expected.version, bytes: raw.length,
          offset: 0, data: encoded, eof: true };
      }
      const bytes: Uint8Array = new Uint8Array(expected.bytes);
      const encoder: util.TextEncoder = new util.TextEncoder();
      let used: number = 0;
      let offset: number = 1;
      let limit: number = ATTACHMENT_PAGE_LINES;
      while (true) {
        if (!this.valid() || serial !== this.previewRead || !this.listed(path, name)) { return undefined; }
        const args: Object | undefined = workspaceReadPayload(this.scope, path, limit, offset);
        if (args === undefined) { return undefined; }
        const response: RpcResult = await this.conn.call(workspaceReadEndpoint(), args);
        if (!this.valid() || serial !== this.previewRead) { return undefined; }
        if (!response.ok || response.value === undefined) {
          const code: string = response.error?.code ?? '';
          if (limit > 1 && (code === 'workspace-file/too-large' || code === 'gateway/bad-request')) {
            limit = Math.max(1, Math.floor(limit / 2));
            continue;
          }
          return undefined;
        }
        const value: Object = response.value;
        this.checkIdentity(value, expected);
        const page: WorkspaceTextPage = checkedTextPage(value, offset, limit);
        // 旧桥用非致命 UTF-8 解码。出现替换字符时无法证明原始字节，拒绝代传。
        if (page.lines === 0 || page.text.includes('\uFFFD')) { return undefined; }
        const chunk: Uint8Array = encoder.encode(page.text);
        if (used + chunk.length > bytes.length) { return undefined; }
        bytes.set(chunk, used);
        used += chunk.length;
        if (page.eof) {
          // .52 的 cutPage 只在行间放 LF。最后一行是否以 LF 结束由整文件字节数判定；
          // TextDecoder may omit a UTF-8 BOM. Never guess the missing bytes:
          // verify a version-pinned original against the complete paged body.
          const missing = bytes.length - used;
          if (missing === 3 || (missing === 4 && !page.trailingLF)) {
            const raw = await this.readOriginal(path, name, expected, serial);
            if (!raw || raw[0] !== 0xef || raw[1] !== 0xbb || raw[2] !== 0xbf ||
              (missing === 4 && raw[raw.length - 1] !== 10)) { return undefined; }
            for (let i = 0; i < used; i++) {
              if (raw[i + 3] !== bytes[i]) { return undefined; }
            }
            bytes.set(raw);
            used = raw.length;
          }
          if (!page.trailingLF && getNumber(value, 'bytes') === expected.bytes && used + 1 === bytes.length) {
            bytes[used++] = 10;
          }
          if (used !== bytes.length) { return undefined; }
          break;
        }
        if (!page.trailingLF && used < bytes.length) { bytes[used++] = 10; }
        if (used >= bytes.length) { return undefined; }
        offset += page.lines;
      }
      const data: string = await new util.Base64Helper().encodeToString(bytes);
      if (!this.valid() || serial !== this.previewRead) { return undefined; }
      const finalStat: WorkspaceFileIdentity = await this.stat(path);
      if (!this.valid() || serial !== this.previewRead || !this.listed(path, name) ||
        finalStat.version !== expected.version || finalStat.bytes !== used || finalStat.absolutePath !== expected.absolutePath) {
        return undefined;
      }
      return { absolutePath: expected.absolutePath, version: expected.version, bytes: used, offset: 0, data: data, eof: true };
    } finally {
      if (this.valid()) {
        this.attaching = false;
        this.publish();
      }
    }
  }
}
