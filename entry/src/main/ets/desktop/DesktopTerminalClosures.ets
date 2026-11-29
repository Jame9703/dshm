import { common } from '@kit.AbilityKit';
import { SESSION_NOT_FOUND } from 'dshcompat';
import { DesktopHostActions, desktopHostProblem } from './DesktopHostActions';
import { finishDesktopDockTerminalClose, stageDesktopDockTerminalClose } from './DesktopRightDockPreference';
import type { DesktopDockLayout } from './DesktopRightDock';

interface TerminalCloseRequest {
  sessionId: string;
  id: string;
}

/** Owns Host cleanup beyond the lifetime of a terminal tab. */
export class DesktopTerminalClosures {
  private readonly host: DesktopHostActions;
  private readonly pending = new Map<string, TerminalCloseRequest>();
  private readonly staging = new Set<string>();
  private readonly running = new Set<string>();
  private readonly closed = new Set<string>();
  private context?: common.Context;
  private origin: string = '';
  private connected: boolean = false;
  private active: boolean = true;
  private generation: number = 0;
  private report: (message: string) => void = (_message: string): void => {};

  constructor(host: DesktopHostActions) { this.host = host; }

  bind(context: common.Context | undefined, origin: string, report: (message: string) => void): void {
    this.context = context;
    this.origin = origin;
    this.report = report;
  }

  connect(): void {
    this.connected = true;
    this.generation++;
    this.pending.forEach((request: TerminalCloseRequest): void => { this.cleanup(request.sessionId, request.id); });
  }

  disconnect(): void { this.connected = false; }

  dispose(): void {
    this.active = false;
    this.disconnect();
  }

  recover(stored: Map<string, string[]>): void {
    stored.forEach((ids: string[], sessionId: string): void => {
      ids.forEach((id: string): void => {
        const key = this.key(sessionId, id);
        if (!this.closed.has(key) && !this.staging.has(key)) {
          this.pending.set(key, { sessionId: sessionId, id: id });
          this.cleanup(sessionId, id);
        }
      });
    });
  }

  hides(sessionId: string, id: string): boolean {
    const key = this.key(sessionId, id);
    return this.pending.has(key) || this.closed.has(key);
  }

  async stage(sessionId: string, id: string, layout: DesktopDockLayout): Promise<boolean> {
    if (!this.active) { return false; }
    const key = this.key(sessionId, id);
    this.staging.add(key);
    try {
      if (!(await stageDesktopDockTerminalClose(this.context, this.origin, sessionId, id, layout))) { return false; }
      this.pending.set(key, { sessionId: sessionId, id: id });
      return true;
    } finally {
      this.staging.delete(key);
    }
  }

  async cleanup(sessionId: string, id: string): Promise<void> {
    const key = this.key(sessionId, id);
    if (!this.active || !this.connected || !this.pending.has(key) || this.running.has(key)) { return; }
    const generation = this.generation;
    this.running.add(key);
    try {
      const result = await this.host.call('terminal/close', { 'agentId': sessionId, 'id': id });
      const code = result.error?.code;
      if (result.ok || code === SESSION_NOT_FOUND || code === 'terminal/unavailable') {
        if (await finishDesktopDockTerminalClose(this.context, this.origin, sessionId, id)) {
          this.pending.delete(key);
          this.closed.add(key);
        }
      } else if (this.active) {
        this.report(desktopHostProblem(result));
      }
    } catch (_) {
      // Keep the saved request for the next connection.
    } finally {
      this.running.delete(key);
      if (generation !== this.generation) { this.cleanup(sessionId, id); }
    }
  }

  private key(sessionId: string, id: string): string { return JSON.stringify([sessionId, id]); }
}
