import { common } from '@kit.AbilityKit';
import { MessageEvents, worker } from '@kit.ArkTS';
import { CoreStore } from 'hostruntime';
import type { DesktopStartupStorageBinding } from './DesktopStorageBindingAuthority';
import { publishDesktopStorageBinding } from './DesktopStorageBindingReceipt';
import { BundledStorageAuthority, matchesInstalledStorageAuthority } from './BundledStorageAuthority';
import { HostStore, restoredWorkspacePickerPaths } from 'platform';
import direct, { DirectAuthorityReadLease } from 'libdshdirect.so';
import { DesktopDirectWorkspaceAdapter, DesktopDirectWorkspaceAuthority,
  DesktopDirectWorkspaceRequest, DesktopDirectWorkspaceSnapshot } from './DesktopDirectWorkspaceSeed';
import { DirectWorkspaceWorkerJob, decodeWorkerReply, encodeWorkerJob, workerReadEvidence } from './DirectWorkspaceWorkerWire';

const WORKER_PATH: string = 'entry/ets/workers/DesktopDirectWorkspaceWorker.ets';
const WAIT_MS: number = 800;

function readFromWorker(job: DirectWorkspaceWorkerJob, started: number): Promise<DesktopDirectWorkspaceSnapshot | undefined> {
  const input: string | undefined = encodeWorkerJob(job);
  if (input === undefined) { return Promise.resolve(undefined); }
  return new Promise<DesktopDirectWorkspaceSnapshot | undefined>((resolve) => {
    let current: worker.ThreadWorker | undefined;
    let timeout: number = -1;
    let settled: boolean = false;
    const finish = (result: DesktopDirectWorkspaceSnapshot | undefined): void => {
      if (settled) { return; }
      settled = true;
      if (timeout >= 0) { clearTimeout(timeout); }
      try { current?.terminate(); } catch (_) {}
      resolve(result);
    };
    const unavailable = (): void => {
      if (!settled) { workerReadEvidence('worker-unavailable', started); }
      finish(undefined);
    };
    try {
      current = new worker.ThreadWorker(WORKER_PATH, { name: 'dsh-direct-read' });
      current.onmessage = (event: MessageEvents): void => {
        try { finish(decodeWorkerReply(event.data, job)); } catch (_) { unavailable(); }
      };
      current.onmessageerror = unavailable;
      current.onAllErrors = unavailable;
      current.onerror = unavailable;
      current.onexit = unavailable;
      timeout = setTimeout((): void => {
        workerReadEvidence('worker-timeout', started);
        finish(undefined);
      }, WAIT_MS);
      current.postMessage(input);
    } catch (_) {
      unavailable();
    }
  });
}

export class DesktopDirectWorkspaceTrial implements DesktopDirectWorkspaceAdapter {
  private readonly context: common.UIAbilityContext;
  private readonly scope: string;
  private readonly capability: BundledStorageAuthority;
  private readonly binding: DesktopStartupStorageBinding;
  private readEpoch: number = 0;

  constructor(context: common.UIAbilityContext, scope: string, capability: BundledStorageAuthority,
    binding: DesktopStartupStorageBinding) {
    this.context = context;
    this.scope = scope;
    this.capability = capability;
    this.binding = binding;
  }

  private currentOwner(request: DesktopDirectWorkspaceRequest): boolean {
    return request.isCurrent() && request.context === this.context && request.scope === this.scope &&
      HostStore.readLocalStartupOrigin(this.context, this.scope) === request.origin;
  }

  async authorize(request: DesktopDirectWorkspaceRequest): Promise<boolean> {
    return this.currentOwner(request);
  }

  async read(request: DesktopDirectWorkspaceRequest): Promise<DesktopDirectWorkspaceSnapshot | undefined> {
    const started: number = Date.now();
    const id: number = ++this.readEpoch;
    try {
      if (!this.currentOwner(request)) { return undefined; }
      const home: string = new CoreStore(this.scope).homeDir();
      const job: DirectWorkspaceWorkerJob = { id: id, origin: request.origin, scope: request.scope,
        home: home, appFiles: this.context.filesDir, sessionId: request.selectedSessionId,
        grantPaths: restoredWorkspacePickerPaths(this.context), compression: this.binding.receipt.encoding };
      workerReadEvidence('worker-dispatched', started);
      const result: DesktopDirectWorkspaceSnapshot | undefined = await readFromWorker(job, started);
      if (result === undefined || id !== this.readEpoch || !this.currentOwner(request) ||
        request.selectedSessionId !== job.sessionId) {
        return undefined;
      }

      workerReadEvidence('worker-confirmed', started, result.value.groups.length, result.value.messages.length);
      return result;
    } catch (_) {
      return undefined;
    }
  }
  publishRead(request: DesktopDirectWorkspaceRequest, authority: DesktopDirectWorkspaceAuthority,
    assign: () => boolean): boolean {
    const started: number = Date.now();
    try {
      if (authority.scope !== request.scope || !authority.generation || !request.isCurrent()) { return false; }
      const directory = authority.directory;
      if (directory !== undefined && !restoredWorkspacePickerPaths(this.context).includes(directory.path)) { return false; }
      const home: string = new CoreStore(this.scope).homeDir();
      return publishDesktopStorageBinding(home, this.binding.receipt, (): boolean => {
        const permit: DirectAuthorityReadLease | undefined = direct.tryAcquireDirectAuthorityRead(home, authority.generation);
        if (permit === undefined) {
          workerReadEvidence('worker-publication-declined', started);
          return false;
        }
        try {
          return permit.generation === authority.generation && this.currentOwner(request) &&
            matchesInstalledStorageAuthority(this.scope, this.capability) && this.binding.stillCurrent() &&
            (directory === undefined || direct.stampDirectGrantedDirectory(directory.path) === directory.stamp) && assign();
        } finally {
          direct.closeDirectAuthorityRead(permit.handle);
        }
      });
    } catch (_) {
      return false;
    }
  }
}
