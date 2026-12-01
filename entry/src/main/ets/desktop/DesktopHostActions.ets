import { Connection, getArray, getBoolean, getRecord, getString, RemoteFailure, RpcCancellation, rpcFail } from 'connection';
import type { DuplexStream, RpcResult, StreamSink } from 'connection';
import { argsFor, MODEL_CATALOG_ENDPOINT, REMOTE_ACCESS_FOLLOW_ENDPOINT, SKILLS_LIST_ENDPOINT, TIMELINE_EDIT_ROUTE } from 'dshcompat';
import { desktopChangeSummary, DesktopChangeSummary } from './DesktopArtifacts';
import { desktopModelCatalog } from './DesktopModelCatalog';
import type { DesktopModelCatalogResult } from './DesktopModelCatalog';
import { DesktopSkill, readDesktopSkills } from './DesktopSkills';
import { DesktopRemoteAccessFeed } from './DesktopRemoteAccessFeed';
import { COT_TRANSLATION_LIMITS_ENDPOINT } from './DesktopCotTranslationSettingsModel';

import { desktopFileAssociationKey, desktopFileOpenApplications } from './DesktopOpenInApp';
import type { DesktopOpenInAppOption } from './DesktopOpenInApp';

const MAX_APPLICATION_ICONS: number = 34;
const FILE_OPEN_DRIVE = new RegExp('^[A-Za-z]:');

function fileOpenHostPath(path: string): boolean {
  if (!path || path.length > 4096 || path.includes('\0')) { return false; }
  return path.startsWith('/') || (path.charCodeAt(0) === 92 && path.charCodeAt(1) === 92) ||
    (FILE_OPEN_DRIVE.test(path) && (path.charCodeAt(2) === 47 || path.charCodeAt(2) === 92));
}

interface WorkspaceFileAssociationAnswer {
  sequence: number;
  apps: DesktopOpenInAppOption[];
}

function sameWorkspaceFileApplications(a: DesktopOpenInAppOption[], b: DesktopOpenInAppOption[]): boolean {
  return a.length === b.length && a.every((app: DesktopOpenInAppOption, index: number): boolean => {
    const current = b[index];
    return app.id === current.id && app.label === current.label && app.systemDefault === current.systemDefault &&
      app.icon === current.icon;
  });
}

export interface DesktopWorkspaceByteRange {
  offset: number;
  length: number;
}

export interface DesktopReasoningTranslationSetting {
  revision: number;
  locale: string;
}

export class DesktopHostActions {
  private readonly connection: Connection;
  private remoteAccess?: DesktopRemoteAccessFeed;
  private openInAppCatalogue?: Promise<string[]>;
  private fileOpenDesktop?: Promise<boolean>;
  private fileOpenFinder: boolean = false;
  private fileAssociationSequence: number = 0;
  private fileAssociationRefresh?: RpcCancellation;
  private readonly fileAssociations = new Map<string, WorkspaceFileAssociationAnswer>();
  private readonly fileAssociationListeners = new Map<string, Set<() => void>>();
  private readonly applicationIcons = new Map<string, Promise<string | undefined>>();
  private readonly referencePaths: Map<string, Promise<boolean>> = new Map();
  private readonly skillCatalogs: Map<string, Promise<DesktopSkill[] | undefined>> = new Map();
  private readonly changes: Map<string, Promise<DesktopChangeSummary | undefined>> = new Map();
  private modelCatalogWatchers?: Set<() => void>;
  private modelProviderWatchers?: Set<() => void>;
  private permissionDefaultWatchers?: Set<() => void>;
  private modelCatalogRequest?: Promise<DesktopModelCatalogResult>;
  private modelCatalogSettled: boolean = false;
  private reasoningTranslation?: DesktopReasoningTranslationSetting;
  private reasoningLimits?: Promise<RpcResult>;
  private readonly reasoningWatchers = new Set<() => void>();

  constructor(connection: Connection) {
    this.connection = connection;
  }

  isLoopbackHost(): boolean { return this.connection.getConfig()?.isLoopback === true; }

  workspaceApplications(): Promise<string[]> {
    this.openInAppCatalogue ??= this.connection.readOpenInAppApplications().then((apps: string[]): string[] => {
      this.fileOpenFinder = apps.includes('finder');
      return apps;
    });
    return this.openInAppCatalogue;
  }

  openWorkspaceInApp(app: string, path: string): Promise<boolean> {
    return this.connection.openWorkspaceInApp(app, path);
  }

  openDirectoryInApp(app: string, path: string): Promise<boolean> {
    return this.connection.openDirectoryInApp(app, path);
  }

  workspaceApplicationIcon(id: string): Promise<string | undefined> {
    const cached = this.applicationIcons.get(id);
    if (cached !== undefined) { return cached; }
    const read = this.connection.readOpenInAppIcon(id).catch((): undefined => undefined);
    if (this.applicationIcons.size < MAX_APPLICATION_ICONS) { this.applicationIcons.set(id, read); }
    return read;
  }

  watchRemoteAccess(sink: StreamSink): () => void {
    const feed = this.remoteAccess ?? new DesktopRemoteAccessFeed((listener: StreamSink): (() => void) | undefined =>
      this.watch(REMOTE_ACCESS_FOLLOW_ENDPOINT, {}, listener));
    this.remoteAccess = feed;
    return feed.subscribe(sink);
  }

  sessionSkills(sessionId: string): Promise<DesktopSkill[] | undefined> {
    const cached = this.skillCatalogs.get(sessionId);
    if (cached !== undefined) { return cached; }
    if (this.skillCatalogs.size >= 64) {
      const oldest = this.skillCatalogs.keys().next();
      if (!oldest.done) { this.skillCatalogs.delete(oldest.value); }
    }
    const task = this.call(SKILLS_LIST_ENDPOINT, { 'sessionId': sessionId })
      .then((result: RpcResult): DesktopSkill[] | undefined => {
        const skills = result.ok ? readDesktopSkills(result.value) : undefined;
        if (skills === undefined && this.skillCatalogs.get(sessionId) === task) { this.skillCatalogs.delete(sessionId); }
        return skills;
      });
    this.skillCatalogs.set(sessionId, task);
    return task;
  }

  clearSkillCatalog(sessionId?: string): void {
    if (sessionId === undefined) { this.skillCatalogs.clear(); }
    else { this.skillCatalogs.delete(sessionId); }
  }

  watchModelCatalog(listener: () => void): () => void {
    const watchers = this.modelCatalogWatchers ?? new Set<() => void>();
    this.modelCatalogWatchers = watchers;
    watchers.add(listener);
    return (): void => { watchers.delete(listener); };
  }

  modelCatalogChanged(): void {
    this.modelCatalogRequest = undefined;
    this.modelCatalogSettled = false;
    this.modelCatalogWatchers?.forEach((listener: () => void): void => { listener(); });
    this.modelProvidersChanged();
  }

  watchModelProviders(listener: () => void): () => void {
    const watchers = this.modelProviderWatchers ?? new Set<() => void>();
    this.modelProviderWatchers = watchers;
    watchers.add(listener);
    return (): void => { watchers.delete(listener); };
  }

  modelProvidersChanged(invalidateReasoning: boolean = true): void {
    this.modelProviderWatchers?.forEach((listener: () => void): void => { listener(); });
    if (invalidateReasoning && this.reasoningTranslation !== undefined) { this.invalidateReasoningTranslation(); }
  }

  setReasoningTranslation(value?: DesktopReasoningTranslationSetting): void {
    if (this.reasoningTranslation?.revision === value?.revision &&
      this.reasoningTranslation?.locale === value?.locale) { return; }
    this.reasoningTranslation = value;
    this.invalidateReasoningTranslation();
  }

  reasoningTranslationSetting(): DesktopReasoningTranslationSetting | undefined { return this.reasoningTranslation; }

  watchReasoningTranslation(listener: () => void): () => void {
    this.reasoningWatchers.add(listener);
    return (): void => { this.reasoningWatchers.delete(listener); };
  }

  invalidateReasoningTranslation(): void {
    this.reasoningLimits = undefined;
    this.reasoningWatchers.forEach((listener: () => void): void => { listener(); });
  }

  readReasoningTranslationLimits(): Promise<RpcResult> {
    const previous = this.reasoningLimits;
    if (previous !== undefined) { return previous; }
    const read = this.call(COT_TRANSLATION_LIMITS_ENDPOINT).then((result: RpcResult): RpcResult => {
      if (!result.ok && this.reasoningLimits === read) { this.reasoningLimits = undefined; }
      return result;
    });
    this.reasoningLimits = read;
    return read;
  }

  watchPermissionDefaults(listener: () => void): () => void {
    const watchers = this.permissionDefaultWatchers ?? new Set<() => void>();
    this.permissionDefaultWatchers = watchers;
    watchers.add(listener);
    return (): void => { watchers.delete(listener); };
  }

  permissionDefaultsChanged(): void {
    this.permissionDefaultWatchers?.forEach((listener: () => void): void => { listener(); });
  }

  modelCatalog(refresh: boolean = false): Promise<DesktopModelCatalogResult> {
    const previous = this.modelCatalogRequest;
    if (previous !== undefined && (!refresh || !this.modelCatalogSettled)) { return previous; }
    this.modelCatalogSettled = false;
    const request = this.call(MODEL_CATALOG_ENDPOINT).then((result: RpcResult): DesktopModelCatalogResult => {
      if (this.modelCatalogRequest === request) {
        this.modelCatalogSettled = true;
        if (!result.ok) { this.modelCatalogRequest = undefined; }
      }
      return result.ok ? { catalog: desktopModelCatalog(result.value), problem: '' } :
        { problem: result.error?.message || '无法读取模型目录' };
    });
    this.modelCatalogRequest = request;
    return request;
  }

  canOpenWorkspacePath(): Promise<boolean> {
    this.fileOpenDesktop ??= this.call('session/canOpenWorkspacePath', {}, 6000, 16384)
      .then((result: RpcResult): boolean => result.ok && result.value === true).catch((): boolean => false);
    return this.fileOpenDesktop;
  }

  async verifiedWorkspaceFilePath(sessionId: string, path: string, cancellation?: RpcCancellation): Promise<string> {
    const result = await this.call('workspaceFiles/stat', { 'workspaceFileScopeId': sessionId, 'path': path },
      8000, 32768, true, cancellation).catch((): undefined => undefined);
    if (result?.ok !== true || getString(result.value, 'kind') !== 'file') { return ''; }
    const absolute = getString(result.value, 'absolutePath') ?? '';
    return fileOpenHostPath(absolute) ? absolute : '';
  }

  hasWorkspaceFinder(): boolean { return this.fileOpenFinder; }

  cachedWorkspacePathApplications(path: string): DesktopOpenInAppOption[] | undefined {
    return this.fileAssociations.get(desktopFileAssociationKey(path))?.apps;
  }

  observeWorkspacePathApplications(path: string, listener: () => void): () => void {
    const key = desktopFileAssociationKey(path);
    const listeners = this.fileAssociationListeners.get(key) ?? new Set<() => void>();
    this.fileAssociationListeners.set(key, listeners);
    listeners.add(listener);
    return (): void => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.fileAssociationListeners.get(key) === listeners) {
        this.fileAssociationListeners.delete(key);
      }
    };
  }

  refreshFileContextApplications(path: string): Promise<void> {
    this.fileAssociationRefresh?.cancel();
    const cancellation = new RpcCancellation();
    this.fileAssociationRefresh = cancellation;
    return this.workspacePathApplications(path, cancellation).then((): void => {
      if (this.fileAssociationRefresh === cancellation) { this.fileAssociationRefresh = undefined; }
    });
  }

  async workspacePathApplications(path: string, cancellation?: RpcCancellation): Promise<DesktopOpenInAppOption[] | undefined> {
    if (!fileOpenHostPath(path)) { return undefined; }
    const sequence = ++this.fileAssociationSequence;
    const result = await this.call('session/workspacePathApplications', { 'path': path }, 10000, 2 * 1024 * 1024,
      true, cancellation).catch((): undefined => undefined);
    const apps = result?.ok === true ? desktopFileOpenApplications(result.value) : undefined;
    if (apps === undefined || cancellation?.cancelled === true) { return apps; }
    const key = desktopFileAssociationKey(path);
    const stored = this.fileAssociations.get(key);
    if (stored === undefined || sequence >= stored.sequence) {
      const same = stored !== undefined && sameWorkspaceFileApplications(stored.apps, apps);
      this.fileAssociations.set(key, { sequence: sequence, apps: same ? stored.apps : apps });
      if (!same) { this.fileAssociationListeners.get(key)?.forEach((listener: () => void): void => listener()); }
    }
    return apps;
  }

  async openWorkspacePath(path: string, reveal: boolean, application: string = ''): Promise<boolean> {
    if (!fileOpenHostPath(path) || application.length > 4096 || application.includes('\0')) { return false; }
    const request: Record<string, Object> = { 'path': path };
    if (reveal) { request['action'] = 'reveal'; }
    else if (application) { request['application'] = application; }
    const result = await this.call('session/openWorkspacePath', request, 15000, 32768, true).catch((): undefined => undefined);
    return result?.ok === true && getBoolean(result.value, 'opened') === true;
  }

  watch(endpoint: string, body: Record<string, Object>, sink: StreamSink): (() => void) | undefined {
    const args = argsFor(endpoint, body);
    return args === undefined ? undefined : this.connection.openStream(endpoint, args, sink);
  }

  attach(endpoint: string, body: Record<string, Object>, sink: StreamSink): DuplexStream | undefined {
    const args = argsFor(endpoint, body);
    return args === undefined ? undefined : this.connection.openDuplexStream(endpoint, args, sink);
  }

  async call(endpoint: string, body: Record<string, Object | null> = {},
    optionsTimeoutMs: number = 15000, responseLimit?: number, sensitiveBody?: boolean,
    cancellation?: RpcCancellation): Promise<RpcResult> {
    const args = argsFor(endpoint, body);
    if (args === undefined) {
      return rpcFail(new RemoteFailure('unsupported', '当前宿主协议不提供此操作', ''));
    }
    return this.connection.call(endpoint, args,
      { timeoutMs: optionsTimeoutMs, responseLimit: responseLimit, sensitiveBody: sensitiveBody,
        cancellation: cancellation });
  }

  readWorkspaceBytes(sessionId: string, path: string, limit: number,
    range?: DesktopWorkspaceByteRange, timeoutMs?: number): Promise<RpcResult> {
    const endpoint = 'workspaceFiles/readBytes';
    const options: Record<string, Object> = {};
    if (range !== undefined) {
      const window: Record<string, Object> = { 'offset': range.offset, 'length': range.length };
      options['range'] = window;
    }
    const body: Record<string, Object> = { 'workspaceFileScopeId': sessionId, 'path': path, 'options': options };
    const args = argsFor(endpoint, body);
    if (args === undefined) {
      return Promise.resolve(rpcFail(new RemoteFailure('unsupported', '当前宿主协议不支持文件字节读取', '')));
    }
    return this.connection.call(endpoint, args, { byteAttachment: true, responseLimit: limit + 64 * 1024,
      sensitiveBody: true, timeoutMs: timeoutMs });
  }

  editTimeline(payload: Object): Promise<RpcResult> {
    return this.connection.editTimeline(TIMELINE_EDIT_ROUTE, payload);
  }

  referencePathExists(sessionId: string, path: string): Promise<boolean> {
    const key = JSON.stringify([sessionId, path]);
    const cached = this.referencePaths.get(key);
    if (cached !== undefined) { return cached; }
    if (this.referencePaths.size >= 256) {
      const oldest = this.referencePaths.keys().next();
      if (!oldest.done) { this.referencePaths.delete(oldest.value); }
    }
    const request = this.call('workspaceFiles/stat', { 'workspaceFileScopeId': sessionId, 'path': path }, 5000)
      .then((result: RpcResult): boolean => {
        const code = result.error?.code;
        if (result.ok || code === 'workspace-file/not-regular-file') { return true; }
        if (code !== 'workspace-file/not-found' && this.referencePaths.get(key) === request) {
          this.referencePaths.delete(key);
        }
        return false;
      });
    this.referencePaths.set(key, request);
    return request;
  }

  changeSummary(sessionId: string, sequence: number): Promise<DesktopChangeSummary | undefined> {
    const key = `${sessionId}:${sequence}`;
    const cached = this.changes.get(key);
    if (cached !== undefined) {
      return cached;
    }
    if (this.changes.size >= 64) {
      const oldest = this.changes.keys().next();
      if (!oldest.done) {
        this.changes.delete(oldest.value);
      }
    }
    const task = this.connection.readApiDocument('changes.summary', {
      'sessionId': sessionId, 'seq': String(sequence)
    }).then((result: RpcResult): DesktopChangeSummary | undefined => {
      if (!result.ok && result.error?.httpStatus !== 404) {
        this.changes.delete(key);
      }
      return desktopChangeSummary(result.value);
    });
    this.changes.set(key, task);
    return task;
  }

  changeDiff(sessionId: string, sequence: number, index: number): Promise<RpcResult> {
    return this.connection.readApiDocument('changes.diff', {
      'sessionId': sessionId, 'seq': String(sequence), 'index': String(index)
    });
  }

  accountContactDocument(): Promise<RpcResult> {
    return this.connection.readApiDocument('dshm.account.contact', {});
  }
}

export function desktopHostProblem(result: RpcResult): string {
  if (!result.ok) {
    return result.error?.message || '宿主请求失败';
  }
  const value = result.value;
  const code = getString(value, 'code');
  if (code === 'schedule_conflict') {
    return '任务已在其他窗口修改，请刷新后重试';
  }
  if (code === 'schedule_execution_pending') {
    return '任务已在排队或运行';
  }
  if (code === 'schedule_not_found' || code === 'delivery_cursor_not_found') {
    return '任务或投递记录已变化，请刷新后重试';
  }
  const outcome = getString(value, 'application');
  if (outcome === 'failed' || outcome === 'overridden' || outcome === 'cancelled') {
    const error = getRecord(value, 'error');
    return getString(error, 'message') || getString(error, 'code') || (
      outcome === 'overridden' ? '当前配置覆盖了本次操作' :
        outcome === 'cancelled' ? '操作已取消' : '宿主未能应用修改'
    );
  }
  return '';
}

export function desktopHostItems(result: RpcResult): Object[] {
  const wrapped: Record<string, Object> = { 'items': result.value ?? '' };
  return getArray(wrapped, 'items') ?? [];
}

export function desktopLocalizedText(value: Object | undefined, field: string, locale: string = ''): string {
  const map = getRecord(value, field);
  const language = locale.split('-')[0];
  return getString(value, field) || (locale ? getString(map, locale) || getString(map, language) ||
    (language === 'en' ? getString(map, 'en-US') : '') : '') || getString(map, 'zh-CN') || getString(map, 'zh') ||
    getString(map, 'en-US') || getString(map, 'en') || '';
}
