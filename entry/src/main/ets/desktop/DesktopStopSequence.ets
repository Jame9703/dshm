export type DesktopStopRegion = 'transcript' | 'composer';

export interface DesktopStopTarget {
  sessionId: string;
  turnSequence: number;
  region: DesktopStopRegion;
}

interface DesktopStopPress {
  target: DesktopStopTarget;
  timestamp: number;
}

const STOP_INTERVAL_NS: number = 500_000_000;

/** ArkUI repeat events have no repeat flag. A second press requires an intervening key-up. */
export class DesktopStopSequence {
  private first?: DesktopStopPress;
  private heldDevice?: number;
  private readonly modifiers = new Set<string>();

  disarm(): void { this.first = undefined; }

  reset(): void {
    this.disarm();
    this.heldDevice = undefined;
    this.modifiers.clear();
  }

  updateModifier(device: number, code: number, down: boolean): void {
    const id = `${device}:${code}`;
    if (down) { this.modifiers.add(id); this.disarm(); }
    else { this.modifiers.delete(id); }
  }

  hasModifier(): boolean { return this.modifiers.size > 0; }

  release(device: number): void {
    if (this.heldDevice === device) { this.heldDevice = undefined; }
  }

  retain(sessionId: string, turnSequence: number): void {
    const first = this.first;
    if (first !== undefined && (first.target.sessionId !== sessionId || first.target.turnSequence !== turnSequence)) {
      this.disarm();
    }
  }

  press(target: DesktopStopTarget | undefined, timestamp: number, device: number): boolean {
    const repeated = this.heldDevice === device;
    this.heldDevice = device;
    const first = this.first;
    this.disarm();
    if (target === undefined || repeated || !Number.isFinite(timestamp)) { return false; }
    const age = first === undefined ? -1 : timestamp - first.timestamp;
    if (first !== undefined && age >= 0 && age <= STOP_INTERVAL_NS &&
      first.target.sessionId === target.sessionId && first.target.turnSequence === target.turnSequence &&
      first.target.region === target.region) { return true; }
    this.first = { target: target, timestamp: timestamp };
    return false;
  }
}
