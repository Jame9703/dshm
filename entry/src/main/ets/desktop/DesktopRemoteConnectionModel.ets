import { url } from '@kit.ArkTS';
import { getArray, getBoolean, getNumber, getString } from 'connection';
import type { RpcResult } from 'connection';

export const DESKTOP_REMOTE_CONNECTION: string = 'remote-connection';

interface DesktopRemoteDeployment {
  address: string;
  availability: string;
  canReadLogin: boolean;
  pollMs: number;
}

interface DesktopRemoteTicket {
  id: string;
  address: string;
}

export interface DesktopRemotePairing {
  id: string;
  code: string;
  sourceIp: string;
}

export interface DesktopRemoteConnectionView {
  phase: string;
  statusError: string;
  address: string;
  availability: string;
  http: boolean;
  linkBusy: boolean;
  linkNotice: string;
  linkWarning: boolean;
  ticketAddress: string;
  hasTicket: boolean;
  seconds: number;
  pairingVisible: boolean;
  pairingLoading: boolean;
  pairingError: boolean;
  pairingBusy: boolean;
  pairingNotice: string;
  pairing: DesktopRemotePairing[];
}

type DesktopRemoteCall = (method: string, body: Record<string, Object | null>) => Promise<RpcResult>;
type DesktopRemoteClipboard = (text: string) => Promise<boolean>;
type DesktopRemoteClock = () => number;
type DesktopRemoteListener = (view: DesktopRemoteConnectionView) => void;

export function emptyDesktopRemoteConnection(): DesktopRemoteConnectionView {
  return { phase: 'loading', statusError: '', address: '', availability: '', http: false, linkBusy: false,
    linkNotice: '', linkWarning: false, ticketAddress: '', hasTicket: false, seconds: 0, pairingVisible: false,
    pairingLoading: false, pairingError: false, pairingBusy: false, pairingNotice: '', pairing: [] };
}

function origin(address: string): string {
  if (!address) { return ''; }
  try {
    const parsed = url.URL.parseURL(address);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password ?
      parsed.protocol + '//' + parsed.host : '';
  } catch (_) { return ''; }
}

function deploymentOf(value?: Object): DesktopRemoteDeployment | undefined {
  const address = getString(value, 'url') ?? '';
  const availability = getString(value, 'availability') ?? '';
  if (!origin(address) || (availability !== 'available' && availability !== 'unreachable-host' &&
    availability !== 'untrusted-host')) { return undefined; }
  return { address: address, availability: availability, canReadLogin: getBoolean(value, 'loginUrlAllowed') === true,
    pollMs: Math.max(250, getNumber(value, 'pollIntervalMs') ?? 1000) };
}

function pairingOf(rows: Object[]): DesktopRemotePairing[] {
  const result: DesktopRemotePairing[] = [];
  for (const row of rows) {
    const id = getString(row, 'id') ?? '';
    const code = getString(row, 'code') ?? '';
    if (id && code) { result.push({ id: id, code: code, sourceIp: getString(row, 'sourceIp') ?? '' }); }
  }
  return result;
}

function outcome(value: string): string {
  return value === 'used' || value === 'expired' || value === 'cancelled' || value === 'replaced' ? value : 'replaced';
}

/** Owns one displayed settings visit. Issued login URLs only live in memory. */
export class DesktopRemoteConnectionModel {
  private readonly call: DesktopRemoteCall;
  private readonly clipboard: DesktopRemoteClipboard;
  private readonly clock: DesktopRemoteClock;
  private readonly onChange: DesktopRemoteListener;
  private active: boolean = true;
  private deployment?: DesktopRemoteDeployment;
  private ticket?: DesktopRemoteTicket;
  private phase: string = 'loading';
  private statusError: string = '';
  private deadline: number = 0;
  private qrRead: number = 0;
  private qrTimer: number = -1;
  private expiryTimer: number = -1;
  private clockTimer: number = -1;
  private linkRead: number = 0;
  private loginAddress: string = '';
  private linkBusy: boolean = false;
  private linkNotice: string = '';
  private linkWarning: boolean = false;
  private pairingRead: number = 0;
  private pairingTimer: number = -1;
  private pairingVisible: boolean = false;
  private pairingLoading: boolean = false;
  private pairingError: boolean = false;
  private pairingBusy: boolean = false;
  private pairingNotice: string = '';
  private pairing: DesktopRemotePairing[] = [];

  constructor(call: DesktopRemoteCall, clipboard: DesktopRemoteClipboard, clock: DesktopRemoteClock,
    onChange: DesktopRemoteListener) {
    this.call = call;
    this.clipboard = clipboard;
    this.clock = clock;
    this.onChange = onChange;
  }

  stop(): void {
    this.active = false;
    this.clearQrPolling();
    clearTimeout(this.pairingTimer);
    this.deployment = undefined;
    this.ticket = undefined;
    this.loginAddress = '';
    this.pairing = [];
  }

  reload(): void {
    if (!this.active || this.phase === 'creating' || this.phase === 'cancelling') { return; }
    const read = this.clearQrPolling();
    this.phase = 'loading';
    this.statusError = '';
    const id = this.ticket?.id ?? null;
    if (id !== null) { this.scheduleExpiry(read); }
    this.publish();
    this.readStatus(read, id);
  }

  private async readStatus(read: number, id: string | null): Promise<void> {
    const result = await this.call('remoteConnection/status', { 'id': id });
    if (!this.currentQr(read)) { return; }
    const deployment = result.ok ? deploymentOf(result.value) : undefined;
    if (deployment === undefined) {
      if (result.error?.code === 'remote-connection/owner-required') { this.withdrawOwner(); }
      this.failQr(id === null ? 'load' : 'status');
      return;
    }
    const previous = this.deployment;
    this.deployment = deployment;
    if (previous?.address !== deployment.address || previous?.canReadLogin !== deployment.canReadLogin) {
      const link = ++this.linkRead;
      this.loginAddress = '';
      this.linkWarning = false;
      this.linkNotice = '';
      if (deployment.canReadLogin) { this.readLoginAddress(link, deployment.address); }
    }
    if (!this.pairingVisible && !this.pairingLoading && !this.pairingError) { this.readPairing(); }
    const state = getString(result.value, 'ticket') ?? 'none';
    this.statusError = '';
    if (id !== null && state === 'pending' && deployment.availability === 'available' && this.ticket !== undefined) {
      this.phase = 'pending';
      this.scheduleQr(read, deployment.pollMs);
    } else {
      this.clearQrPolling();
      this.phase = id === null ? 'ready' : outcome(state);
      this.ticket = undefined;
    }
    this.publish();
  }

  async create(): Promise<void> {
    const deployment = this.deployment;
    if (!this.active || this.qrBusy() || deployment?.availability !== 'available') { return; }
    const read = this.clearQrPolling();
    this.phase = 'creating';
    this.statusError = '';
    this.ticket = undefined;
    this.publish();
    const result = await this.call('remoteConnection/create', {});
    if (!this.currentQr(read)) { return; }
    const id = getString(result.value, 'id') ?? '';
    const address = getString(result.value, 'url') ?? '';
    const lifetime = getNumber(result.value, 'lifetimeMs') ?? 0;
    if (!result.ok || !id || origin(address) !== origin(deployment.address) || lifetime <= 0) {
      if (result.error?.code === 'remote-connection/owner-required') { this.withdrawOwner(); }
      this.failQr('create');
      return;
    }
    this.deadline = this.clock() + lifetime;
    this.ticket = { id: id, address: address };
    this.phase = 'pending';
    this.scheduleQr(read, deployment.pollMs);
    this.publish();
  }

  async cancel(): Promise<void> {
    if (!this.active || this.qrBusy() || this.ticket === undefined) { return; }
    const id = this.ticket.id;
    const read = this.clearQrPolling();
    this.phase = 'cancelling';
    this.statusError = '';
    this.scheduleExpiry(read);
    this.publish();
    const result = await this.call('remoteConnection/cancel', { 'id': id });
    if (!this.currentQr(read)) { return; }
    if (!result.ok) {
      if (result.error?.code === 'remote-connection/owner-required') { this.withdrawOwner(); }
      this.failQr('cancel');
      return;
    }
    this.clearQrPolling();
    this.ticket = undefined;
    this.phase = outcome(typeof result.value === 'string' ? result.value : '');
    this.publish();
  }

  private currentQr(read: number): boolean { return this.active && this.qrRead === read; }

  private qrBusy(): boolean { return this.phase === 'loading' || this.phase === 'creating' || this.phase === 'cancelling'; }

  private clearQrPolling(): number {
    clearTimeout(this.qrTimer);
    clearTimeout(this.expiryTimer);
    clearInterval(this.clockTimer);
    this.qrTimer = -1;
    this.expiryTimer = -1;
    this.clockTimer = -1;
    return ++this.qrRead;
  }

  private scheduleQr(read: number, pollMs: number): void {
    this.scheduleExpiry(read);
    this.qrTimer = setTimeout((): void => {
      if (this.currentQr(read)) { this.readStatus(read, this.ticket?.id ?? null); }
    }, Math.min(Math.max(1, this.deadline - this.clock()), pollMs));
    if (this.clockTimer < 0) {
      this.clockTimer = setInterval((): void => { if (this.currentQr(read)) { this.publish(); } }, 1000);
    }
  }

  private scheduleExpiry(read: number): void {
    if (this.expiryTimer >= 0) { return; }
    this.expiryTimer = setTimeout((): void => {
      if (!this.currentQr(read)) { return; }
      this.clearQrPolling();
      this.ticket = undefined;
      this.phase = 'expired';
      this.statusError = '';
      this.publish();
    }, Math.max(1, this.deadline - this.clock()));
  }

  private failQr(error: string): void {
    this.phase = 'error';
    this.statusError = error;
    clearInterval(this.clockTimer);
    this.clockTimer = -1;
    this.publish();
  }

  private withdrawOwner(): void {
    this.clearQrPolling();
    this.ticket = undefined;
    this.deployment = undefined;
    this.linkRead++;
    this.loginAddress = '';
    this.linkNotice = '';
    this.linkWarning = false;
    this.pairingRead++;
    clearTimeout(this.pairingTimer);
    this.pairing = [];
    this.pairingVisible = false;
    this.pairingLoading = false;
    this.pairingError = false;
    this.pairingBusy = false;
    this.pairingNotice = '';
  }

  private async readLoginAddress(read: number, address: string): Promise<void> {
    const result = await this.call('remoteConnection/loginUrl', {});
    if (!this.active || this.linkRead !== read) { return; }
    if (result.error?.code === 'remote-connection/owner-required') {
      this.withdrawOwner();
      this.failQr('load');
      return;
    }
    const login = result.ok && typeof result.value === 'string' ? result.value : '';
    if (origin(login) === origin(address)) { this.loginAddress = login; }
    this.publish();
  }

  async copy(): Promise<void> {
    const address = this.loginAddress || this.deployment?.address || '';
    if (!this.active || !address || this.linkBusy) { return; }
    const link = this.linkRead;
    this.linkBusy = true;
    this.linkNotice = '';
    this.publish();
    const copied = await this.clipboard(address);
    if (!this.active) { return; }
    this.linkBusy = false;
    if (this.linkRead === link) {
      this.linkNotice = copied ? 'copied' : 'failed';
      if (copied && address === this.loginAddress) { this.linkWarning = true; }
    }
    this.publish();
  }

  async readPairing(): Promise<void> {
    if (!this.active || this.pairingBusy || this.pairingLoading || this.deployment === undefined) { return; }
    clearTimeout(this.pairingTimer);
    const read = ++this.pairingRead;
    this.pairingLoading = true;
    this.pairingError = false;
    this.publish();
    const result = await this.call('remoteConnection/pairingRequests', {});
    if (!this.active || this.pairingRead !== read) { return; }
    this.pairingLoading = false;
    if (result.error?.code === 'remote-connection/owner-required') {
      this.withdrawOwner();
      this.failQr('load');
      return;
    }
    if (result.error?.code === 'remote-access/denied' || result.error?.code === 'unsupported') {
      this.pairing = [];
      this.pairingVisible = false;
      this.publish();
      return;
    }
    const rows = result.ok ? getArray(result.value, 'requests') : undefined;
    if (rows === undefined) {
      this.pairing = [];
      this.pairingError = true;
    } else {
      this.pairingVisible = true;
      this.pairing = pairingOf(rows);
      const pollMs = Math.max(250, getNumber(result.value, 'pollIntervalMs') ?? 1000);
      this.pairingTimer = setTimeout((): void => { this.readPairing(); }, pollMs);
    }
    this.publish();
  }

  async decide(id: string, decision: string): Promise<void> {
    if (!this.active || this.pairingBusy || (decision !== 'allow' && decision !== 'deny') ||
      !this.pairing.some((row: DesktopRemotePairing): boolean => row.id === id)) { return; }
    clearTimeout(this.pairingTimer);
    const read = ++this.pairingRead;
    this.pairingBusy = true;
    this.pairingLoading = false;
    this.pairingNotice = '';
    this.publish();
    const result = await this.call('remoteConnection/decidePairing', { 'id': id, 'decision': decision });
    if (!this.active || this.pairingRead !== read) { return; }
    this.pairingBusy = false;
    if (result.error?.code === 'remote-connection/owner-required') {
      this.withdrawOwner();
      this.failQr('load');
      return;
    }
    const notice = result.ok && typeof result.value === 'string' ? result.value : '';
    const decided = notice === 'approved' || notice === 'denied' || notice === 'unavailable';
    this.pairingNotice = decided ? notice : 'failed';
    if (decided) { this.pairing = this.pairing.filter((row: DesktopRemotePairing): boolean => row.id !== id); }
    this.publish();
    this.readPairing();
  }

  private publish(): void {
    if (!this.active) { return; }
    const seconds = this.ticket === undefined ? 0 : Math.max(0, Math.ceil((this.deadline - this.clock()) / 1000));
    this.onChange({ phase: this.phase, statusError: this.statusError, address: this.loginAddress || this.deployment?.address || '',
      availability: this.deployment?.availability ?? '', http: this.deployment?.address.startsWith('http:') ?? false,
      linkBusy: this.linkBusy, linkNotice: this.linkNotice, linkWarning: this.linkWarning,
      ticketAddress: this.phase === 'pending' && seconds > 0 ? this.ticket?.address ?? '' : '', hasTicket: this.ticket !== undefined,
      seconds: seconds, pairingVisible: this.pairingVisible, pairingLoading: this.pairingLoading, pairingError: this.pairingError,
      pairingBusy: this.pairingBusy, pairingNotice: this.pairingNotice, pairing: this.pairing });
  }
}
