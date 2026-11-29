import { url, util } from '@kit.ArkTS';
import { getArray, getBoolean, getField, getNumber, getRecord, getString, isStringArray, toStringArray } from 'connection';
import type { RpcResult } from 'connection';
import { EVENT_PLUGIN_INSTALL_LOG, EVENT_PLUGIN_INSTALL_STATE, EVENT_PLUGIN_MANAGER_CHANGED } from 'dshcompat';
import { DesktopHostActions, desktopHostProblem } from './DesktopHostActions';

const MAX_OUTPUT: number = 24000;
const NPMMIRROR_REGISTRY: string = 'https://registry.npmmirror.com/';
const OUTPUT_ESCAPE = new RegExp('\\x1b\\[[0-?]*[ -/]*[@-~]|[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]', 'g');

export interface DesktopPluginCatalogTarget {
  name: string;
  version: string;
  spec: string;
  description: string;
}

interface DesktopBundledPluginOffer {
  readonly name: string;
  readonly version: string;
  readonly source: string;
}

function eligibleShippedBundle(row?: Object): boolean {
  return getString(row, 'availability') === 'installation' && getBoolean(row, 'optional') === true &&
    getBoolean(row, 'listedByDefault') === false && getBoolean(row, 'enabled') === false &&
    getField(row, 'error') === undefined && getField(row, 'readOnlyReason') === undefined;
}

function asksNpmMirror(value: string): boolean {
  try {
    const parsed = url.URL.parseURL(value.trim());
    if (!parsed.pathname.endsWith('/')) { parsed.pathname += '/'; }
    return parsed.href === NPMMIRROR_REGISTRY;
  } catch (_) { return false; }
}

interface DesktopPluginInstallSubject {
  readonly kind: string;
  readonly spec: string;
  readonly inputRegistry: string;
  readonly inputPnpmDefault: boolean;
  readonly registry: string;
  readonly pnpmDefault: boolean;
  readonly host: string;
  readonly name: string;
  readonly version: string;
  readonly catalogSelection: boolean;
}

interface DesktopPluginInstallVersionNotice {
  installed: string;
  inspected: string;
  exact: string;
}

export interface DesktopPluginInstallReceipt {
  noDependency: boolean;
  restartReason: string;
  versionNotice?: DesktopPluginInstallVersionNotice;
}

function buildNames(value: Object | undefined, key: string): string[] {
  const entries = getArray(value, key);
  if (entries === undefined || !isStringArray(entries)) { return []; }
  const names = toStringArray(entries);
  return names.every((name: string): boolean => name.length > 0) ? names : [];
}

@Observed
export class DesktopPluginInstall {
  phase: string = 'idle';
  spec: string = '';
  registry: string = '';
  registries: string[] = [];
  name: string = '';
  version: string = '';
  description: string = '';
  source: string = '';
  problem: string = '';
  output: string = '';
  tried: string = '';
  logPath: string = '';
  installedName: string = '';
  receipt?: DesktopPluginInstallReceipt;
  restartRequired: boolean = false;
  enabled: boolean = false;
  enabling: boolean = false;
  pendingBuilds: string[] = [];
  approvedBuilds: string[] = [];
  bundled: boolean = false;
  bundleNotice: string = '';
  mirrorRecovery: boolean = false;
  mirrorGuide: boolean = false;

  private readonly host: DesktopHostActions;
  private readonly listeners: Set<() => void> = new Set();
  private active: boolean = true;
  private inspection: number = 0;
  private requested: string = '';
  private accepted: boolean = false;
  private cancelWhenAccepted: boolean = false;
  private recovering: boolean = false;
  private readRegistries: boolean = false;
  private inspectedRegistry: string = '';
  private inspectedPnpmDefault: boolean = false;
  private inspectedHost: string = '';
  private inspectedKind: string = '';
  private registryAttemptCount: number = 0;
  private pnpmDefault: boolean = false;
  private configuredRegistry: string = '';
  private resolvedRegistry: string = '';
  private mirrorOffer: string | null | undefined = undefined;
  private githubFailure: string = '';
  private catalogSelection: boolean = false;
  private catalogActivation: string = '';
  private requestSubject?: DesktopPluginInstallSubject;
  private bundledOffer?: DesktopBundledPluginOffer;

  constructor(host: DesktopHostActions) { this.host = host; }

  dispose(): void {
    this.active = false;
    this.clearBuildApproval();
    this.clearBundledOffer();
    this.listeners.clear();
  }

  busy(): boolean {
    return this.phase === 'starting' || this.phase === 'running' || this.phase === 'applying' ||
      this.phase === 'cancelling' || this.phase === 'unconfirmed';
  }

  private applying(): boolean { return this.phase === 'applying'; }

  watchCatalog(listener: () => void): () => void {
    this.listeners.add(listener);
    return (): void => { this.listeners.delete(listener); };
  }

  private catalogChanged(): void {
    this.listeners.forEach((listener: () => void): void => { listener(); });
  }

  offer(spec: string, registry: string): void {
    if (spec && !this.busy() && this.phase !== 'checking' && !this.enabling) {
      this.reset();
      this.spec = spec;
      this.registry = registry;
    }
    this.loadRegistries();
  }

  installCatalogTarget(target: DesktopPluginCatalogTarget): void {
    if (!this.active || !target.name || !target.spec || !target.version || this.busy() ||
        this.phase === 'checking' || this.enabling) { return; }
    this.reset();
    this.name = target.name;
    this.spec = target.spec;
    this.version = target.version;
    this.inspectedKind = target.spec.startsWith('link:') ? 'path' : 'registry';
    this.description = target.description;
    this.source = target.spec;
    this.catalogSelection = true;
    this.phase = 'review';
    this.start();
  }

  takeCatalogActivation(): string {
    const pending = this.catalogActivation;
    this.catalogActivation = '';
    return pending;
  }

  private async loadRegistries(): Promise<void> {
    if (this.readRegistries) { return; }
    this.readRegistries = true;
    this.mirrorOffer = undefined;
    this.configuredRegistry = '';
    this.resolvedRegistry = '';
    const result = await this.host.call('pluginManager/registries').catch((): undefined => undefined);
    this.readRegistries = false;
    if (!this.active) { return; }
    if (result?.ok !== true) { return; }
    this.configuredRegistry = getString(result.value, 'registry') ?? '';
    this.resolvedRegistry = getString(result.value, 'resolved') ?? '';
    const configured = getField(result.value, 'registry');
    const fallbacks = getArray(result.value, 'fallbackRegistries') ?? [];
    const candidates: (Object | null | undefined)[] = [configured, ...fallbacks, null];
    for (const candidate of candidates) {
      if (candidate === null && asksNpmMirror(this.resolvedRegistry)) {
        this.mirrorOffer = null;
        break;
      }
      if (typeof candidate === 'string' && asksNpmMirror(candidate)) {
        this.mirrorOffer = candidate;
        break;
      }
    }
    const urls = fallbacks.filter((candidate: Object): boolean => typeof candidate === 'string');
    const entries = [this.configuredRegistry, this.resolvedRegistry, ...toStringArray(urls)];
    this.registries = Array.from(new Set<string>(entries.filter((value: string): boolean => value.length > 0)));
  }

  closeInspection(): void {
    if (this.phase === 'checking') {
      this.inspection++;
      this.phase = 'idle';
    }
    if (this.phase === 'failed') {
      this.clearBuildApproval();
      this.githubFailure = '';
    }
    if (this.bundledOffer !== undefined) { this.revokeBundledOffer(); }
  }

  edit(): void {
    if (!this.busy() && !this.enabling) {
      this.clearBuildApproval();
      this.clearBundledOffer();
      this.clearGithubRecovery();
      this.catalogSelection = false;
      this.receipt = undefined;
      this.phase = 'idle';
      this.problem = '';
    }
  }

  retry(): void {
    if (this.catalogSelection && (this.phase === 'failed' || this.phase === 'cancelled')) {
      this.phase = 'review';
      this.start();
    } else { this.edit(); }
  }

  reset(): void {
    if (this.busy() || this.enabling) { return; }
    this.inspection++;
    this.clearBuildApproval();
    this.clearBundledOffer();
    this.clearGithubRecovery();
    this.phase = 'idle';
    this.spec = '';
    this.registry = '';
    this.inspectedRegistry = '';
    this.inspectedPnpmDefault = false;
    this.inspectedHost = '';
    this.inspectedKind = '';
    this.pnpmDefault = false;
    this.catalogSelection = false;
    this.catalogActivation = '';
    this.problem = '';
    this.output = '';
    this.tried = '';
    this.logPath = '';
    this.installedName = '';
    this.receipt = undefined;
    this.restartRequired = false;
    this.enabled = false;
  }

  private clearGithubRecovery(): void {
    this.githubFailure = '';
    this.mirrorRecovery = false;
    this.mirrorGuide = false;
  }

  setRegistry(value: string): void {
    if (this.phase !== 'idle') { return; }
    this.registry = value;
    this.pnpmDefault = false;
  }

  canRecoverGithub(): boolean {
    return this.active && this.phase === 'failed' && this.githubFailure !== '' && this.mirrorOffer !== undefined;
  }

  githubTimedOut(): boolean { return this.githubFailure === 'timeout'; }

  asksGithubMirror(): boolean {
    const current = this.registry || (this.pnpmDefault ? this.resolvedRegistry :
      this.configuredRegistry || this.resolvedRegistry);
    return asksNpmMirror(current);
  }

  recoverGithub(): void {
    const mirror = this.mirrorOffer;
    if (mirror === undefined || !this.canRecoverGithub()) { return; }
    const alreadyMirror = this.asksGithubMirror();
    this.edit();
    this.spec = '';
    if (!alreadyMirror) {
      this.registry = mirror ?? '';
      this.pnpmDefault = mirror === null;
    }
    this.mirrorRecovery = true;
    this.mirrorGuide = alreadyMirror;
  }

  private clearBundledOffer(): void {
    this.bundledOffer = undefined;
    this.bundled = false;
    this.bundleNotice = '';
  }

  private revokeBundledOffer(): void {
    this.inspection++;
    this.clearBundledOffer();
    this.installedName = '';
    this.enabling = false;
    this.phase = 'idle';
  }

  private async readBundleRows(): Promise<Object[] | undefined> {
    const result = await this.host.call('pluginManager/listBundles').catch((): undefined => undefined);
    if (result?.ok !== true || result.value === undefined) { return undefined; }
    const response: Record<string, Object> = { 'items': result.value };
    return getArray(response, 'items');
  }

  private applyListedBundle(spec: string, row?: Object): boolean {
    if (eligibleShippedBundle(row)) {
      this.name = spec;
      this.version = getString(row, 'version') ?? '';
      this.description = getString(row, 'description') ?? '';
      this.source = getString(row, 'source') ?? '';
      this.installedName = spec;
      this.catalogSelection = false;
      this.restartRequired = false;
      this.enabled = false;
      this.output = '';
      this.logPath = '';
      this.tried = '';
      this.bundledOffer = { name: spec, version: this.version, source: this.source };
      this.bundled = true;
      this.phase = 'done';
      return true;
    }
    const availability = getString(row, 'availability');
    if (availability === 'installation' || availability === 'profile') {
      this.bundleNotice = availability === 'installation' ? 'shipped' : 'installed';
      this.phase = 'idle';
      return true;
    }
    return false;
  }

  async inspect(): Promise<void> {
    if (!this.active || this.phase !== 'idle' || !this.spec.trim()) { return; }
    const version = ++this.inspection;
    this.clearBuildApproval();
    this.clearBundledOffer();
    this.receipt = undefined;
    const spec = this.spec.trim();
    const registry = this.registry.trim();
    const pnpmDefault = this.pnpmDefault;
    this.githubFailure = '';
    this.spec = spec;
    this.registry = registry;
    this.problem = '';
    this.phase = 'checking';
    const rows = await this.readBundleRows();
    if (!this.active || this.inspection !== version) { return; }
    if (this.spec !== spec || this.registry !== registry || this.pnpmDefault !== pnpmDefault) {
      this.phase = 'idle';
      return;
    }
    const listed = rows?.find((row: Object): boolean => getString(row, 'name') === spec);
    if (this.applyListedBundle(spec, listed)) { return; }
    if (registry && !new RegExp('^https?://[^\\s/]+', 'i').test(registry)) {
      this.problem = '请输入 HTTP 或 HTTPS 仓库地址';
      this.phase = 'idle';
      return;
    }
    const opts: Record<string, Object | null> = {};
    if (pnpmDefault) { opts['registry'] = null; }
    else if (registry) { opts['registry'] = registry; }
    const result = await this.host.call('pluginManager/inspect', { 'spec': spec, 'options': opts });
    if (!this.active || this.inspection !== version) { return; }
    if (!result.ok || getString(result.value, 'status') !== 'accepted') {
      this.problem = desktopHostProblem(result) || getString(result.value, 'reason') || '宿主无法识别插件';
      this.phase = 'idle';
      return;
    }
    this.name = getString(result.value, 'name') ?? '';
    this.version = getString(result.value, 'version') ?? '';
    this.description = getString(result.value, 'description') ?? '';
    this.inspectedKind = getString(result.value, 'kind') ?? '';
    const inspectedRegistry = getString(result.value, 'registry');
    this.inspectedRegistry = inspectedRegistry ?? registry;
    this.inspectedPnpmDefault = pnpmDefault && inspectedRegistry === undefined;
    this.inspectedHost = getString(result.value, 'host') ?? '';
    this.source = this.inspectedHost || this.inspectedRegistry;
    this.phase = 'review';
  }

  private clearBuildApproval(): void {
    this.pendingBuilds = [];
    this.approvedBuilds = [];
    this.requestSubject = undefined;
  }

  canApproveBuilds(): boolean {
    const subject = this.requestSubject;
    return this.active && this.phase === 'failed' && this.pendingBuilds.length > 0 && subject !== undefined &&
      subject.spec === this.spec && subject.inputRegistry === this.registry && subject.inputPnpmDefault === this.pnpmDefault &&
      subject.registry === this.inspectedRegistry && subject.pnpmDefault === this.inspectedPnpmDefault &&
      subject.catalogSelection === this.catalogSelection && subject.name === this.name && subject.version === this.version;
  }

  async approveBuildsAndRetry(): Promise<void> {
    const subject = this.requestSubject;
    if (subject === undefined || !this.canApproveBuilds()) { return; }
    await this.installSubject(subject, this.pendingBuilds.slice());
  }

  async start(): Promise<void> {
    if (!this.active || this.phase !== 'review') { return; }
    const subject: DesktopPluginInstallSubject = { kind: this.inspectedKind, spec: this.spec, inputRegistry: this.registry,
      inputPnpmDefault: this.pnpmDefault, registry: this.inspectedRegistry, pnpmDefault: this.inspectedPnpmDefault,
      host: this.inspectedHost, name: this.name, version: this.version, catalogSelection: this.catalogSelection };
    await this.installSubject(subject);
  }

  private async installSubject(subject: DesktopPluginInstallSubject, approvedBuilds?: string[]): Promise<void> {
    this.clearBuildApproval();
    this.requestSubject = subject;
    this.clearGithubRecovery();
    const id = util.generateRandomUUID();
    this.requested = id;
    this.accepted = false;
    this.cancelWhenAccepted = false;
    this.output = '';
    this.logPath = '';
    this.tried = '';
    this.problem = '';
    this.installedName = '';
    this.receipt = undefined;
    this.registryAttemptCount = 0;
    this.enabled = false;
    this.restartRequired = false;
    this.phase = 'starting';
    const opts: Record<string, Object | null> = { 'enabled': subject.catalogSelection, 'requestId': id };
    if (subject.pnpmDefault) { opts['registry'] = null; }
    else if (subject.registry) { opts['registry'] = subject.registry; }
    if (subject.catalogSelection) {
      const expected: Record<string, Object> = { 'name': subject.name, 'version': subject.version };
      opts['expected'] = expected;
      if (!subject.spec.startsWith('link:')) { opts['saveExact'] = true; }
    }
    if (approvedBuilds !== undefined) { opts['approvedBuilds'] = approvedBuilds; }
    const result = await this.host.call('pluginManager/installBundle', { 'spec': subject.spec, 'options': opts }, 180000);
    if (!this.current(id)) { return; }
    if (result.ok) { this.settle(result); return; }
    this.problem = desktopHostProblem(result);
    if (!this.applying()) { this.phase = 'unconfirmed'; }
    this.recover();
  }

  private current(id: string): boolean { return this.active && this.requested === id; }

  async recover(): Promise<void> {
    const id = this.requested;
    if (!id || this.recovering) { return; }
    this.recovering = true;
    const result = await this.host.call('pluginManager/waitForInstall', { 'requestId': id }, 180000);
    this.recovering = false;
    if (!this.current(id)) { return; }
    if (!result.ok) {
      this.problem = desktopHostProblem(result);
      if (this.phase !== 'applying') { this.phase = 'unconfirmed'; }
    } else if (getString(result.value, 'application')) {
      this.settle(result);
    } else {
      this.requested = '';
      this.cancelWhenAccepted = false;
      this.clearBuildApproval();
      this.phase = 'unknown';
      this.problem = '宿主未保留这次安装的结果，请查看插件列表确认';
      this.catalogChanged();
    }
  }

  reconnect(): void {
    if (this.phase === 'unconfirmed' || (this.phase === 'applying' && this.problem)) { this.recover(); }
  }

  async cancel(): Promise<void> {
    const id = this.requested;
    if (!id || !this.busy() || this.phase === 'applying' || this.phase === 'cancelling') { return; }
    const acceptedBefore = this.accepted;
    this.phase = 'cancelling';
    this.problem = '';
    const result = await this.host.call('pluginManager/cancelInstall', { 'requestId': id }, 180000);
    if (!this.current(id)) { return; }
    const status = getString(result.value, 'status');
    if (status === 'cancelled') {
      this.requested = '';
      this.cancelWhenAccepted = false;
      this.clearBuildApproval();
      this.phase = 'cancelled';
      this.catalogChanged();
    } else if (status === 'too-late' || this.applying()) {
      this.phase = 'applying';
    } else if (status === 'not-running' && !acceptedBefore && this.accepted) {
      this.phase = 'running';
      this.cancel();
    } else {
      const retryOnAcceptance = status === 'not-running' && !acceptedBefore;
      this.cancelWhenAccepted = retryOnAcceptance;
      this.phase = retryOnAcceptance ? 'starting' : 'unconfirmed';
      if (!retryOnAcceptance) { this.problem = desktopHostProblem(result) || '宿主未确认取消'; }
    }
  }

  private appendOutput(chunk: string): void {
    this.output = (this.output + chunk.replace(OUTPUT_ESCAPE, '')).slice(-MAX_OUTPUT);
  }

  observe(frame: Object): void {
    const event = getString(frame, 'event');
    if (event === EVENT_PLUGIN_MANAGER_CHANGED) { this.catalogChanged(); }
    if (!this.requested || (event !== EVENT_PLUGIN_INSTALL_STATE && event !== EVENT_PLUGIN_INSTALL_LOG)) { return; }
    const value = getArray(frame, 'args')?.[0];
    if (getString(value, 'requestId') !== this.requested) { return; }
    this.accepted = true;
    if (event === EVENT_PLUGIN_INSTALL_LOG) {
      this.appendOutput(getString(value, 'text') ?? '');
    }
    const phase = getString(value, 'phase');
    if (phase === 'applying') {
      this.phase = 'applying';
      this.cancelWhenAccepted = false;
    } else if (this.phase !== 'applying') {
      if (phase === 'cancelling') { this.phase = 'cancelling'; }
      if (phase === 'installing') {
        const attempt = getRecord(value, 'attempt');
        const index = getNumber(attempt, 'index');
        const total = getNumber(attempt, 'total');
        const registry = getString(attempt, 'registry') ?? '';
        if (index !== undefined) { this.registryAttemptCount = Math.max(this.registryAttemptCount, index); }
        this.tried = index !== undefined && total !== undefined ? `${index} / ${total}  ${registry}` : registry;
      }
      if (phase === 'installing' || this.phase === 'starting') {
        if (this.phase !== 'cancelling') { this.phase = 'running'; }
        if (this.cancelWhenAccepted) { this.cancelWhenAccepted = false; this.cancel(); }
      }
    }
  }

  private settle(result: RpcResult): void {
    const subject = this.requestSubject;
    this.clearBuildApproval();
    this.requested = '';
    this.cancelWhenAccepted = false;
    const value = result.value;
    const output = getRecord(value, 'packageResult');
    this.logPath = getString(output, 'logPath') ?? '';
    const finalOutput = getString(output, 'output') ?? '';
    if (finalOutput && !this.output) { this.appendOutput(finalOutput); }
    const application = getString(value, 'application');
    if (application === 'cancelled') { this.phase = 'cancelled'; this.problem = ''; }
    else if (application === 'applied' || application === 'restart-required') {
      this.phase = 'done';
      this.problem = '';
      this.approvedBuilds = buildNames(value, 'approvedBuilds');
      this.installedName = getString(value, 'bundle') ?? '';
      const installedVersion = getString(value, 'version');
      const registryCount = getArray(value, 'registries')?.length ?? (this.registryAttemptCount || 1);
      const versionNotice: DesktopPluginInstallVersionNotice | undefined = subject !== undefined &&
        subject.kind === 'registry' && subject.name.length > 0 && subject.version.length > 0 && installedVersion !== undefined &&
        installedVersion !== subject.version && registryCount === 1 ?
        { installed: installedVersion, inspected: subject.version, exact: `${subject.name}@${subject.version}` } : undefined;
      this.receipt = { noDependency: this.installedName.length === 0, restartReason: getString(value, 'restartReason') ?? '',
        versionNotice: versionNotice };
      this.version = installedVersion ?? this.version;
      this.restartRequired = application === 'restart-required';
      this.enabled = subject?.catalogSelection ?? this.catalogSelection;
      if (this.enabled && !this.restartRequired) { this.catalogActivation = this.installedName; }
    } else {
      const errorCode = getString(getRecord(value, 'error'), 'code');
      if (result.ok && application === 'failed' && errorCode !== 'stale-approval' && subject !== undefined) {
        this.pendingBuilds = buildNames(value, 'pendingBuilds');
        if (this.pendingBuilds.length > 0) { this.requestSubject = subject; }
        const host = subject.host.toLowerCase().split(':')[0];
        const kind = getString(output, 'kind');
        if (!subject.catalogSelection && getString(value, 'failedAt') === 'spec-host' &&
          (host === 'github.com' || host.endsWith('.github.com')) && (kind === 'network' || kind === 'timeout')) {
          this.githubFailure = kind;
        }
      }
      this.phase = 'failed';
      this.problem = desktopHostProblem(result) || '宿主未确认安装结果';
    }
    this.catalogChanged();
  }

  offersEnable(): boolean {
    return this.phase === 'done' && this.installedName.length > 0 && !this.enabled &&
      (!this.bundled || this.bundledOffer !== undefined || this.enabling);
  }

  private async confirmBundledOffer(offer: DesktopBundledPluginOffer, inspection: number): Promise<boolean> {
    const rows = await this.readBundleRows();
    if (!this.active || this.inspection !== inspection) { return false; }
    if (rows === undefined) {
      this.bundleNotice = 'refresh-failed';
      return false;
    }
    const current = rows.find((row: Object): boolean => getString(row, 'name') === offer.name);
    if (!eligibleShippedBundle(current) || (getString(current, 'version') ?? '') !== offer.version ||
      (getString(current, 'source') ?? '') !== offer.source || this.spec !== offer.name || this.installedName !== offer.name) {
      this.revokeBundledOffer();
      this.bundleNotice = 'changed';
      return false;
    }
    return true;
  }

  async enable(): Promise<string> {
    if (!this.active || this.enabling || !this.offersEnable()) { return ''; }
    const name = this.installedName;
    this.enabling = true;
    if (this.bundled) {
      const offer = this.bundledOffer;
      const inspection = this.inspection;
      this.bundleNotice = '';
      if (offer === undefined || !(await this.confirmBundledOffer(offer, inspection)) ||
        !this.active || this.inspection !== inspection) {
        if (this.active && this.inspection === inspection) { this.enabling = false; }
        return '';
      }
      this.bundledOffer = undefined;
    }
    const result = await this.host.call('pluginManager/setBundleEnabled', { 'name': name, 'enabled': true });
    if (!this.active) { return ''; }
    this.enabling = false;
    this.problem = desktopHostProblem(result);
    if (!this.problem) {
      this.enabled = true;
      this.restartRequired = getString(result.value, 'application') === 'restart-required';
      this.catalogChanged();
      return this.restartRequired ? '' : name;
    }
    return '';
  }
}
