import { getArray, getBoolean, getRecord, getString } from 'connection';
import { SESSION_FORK_ENDPOINT, SESSION_RENAME_ENDPOINT } from 'dshcompat';

const RENAME: number = 1;
const FORK: number = 2;

function archivedActionBit(endpoint: string): number {
  return endpoint === SESSION_RENAME_ENDPOINT ? RENAME : endpoint === SESSION_FORK_ENDPOINT ? FORK : 0;
}

function validGrant(grant: Object): boolean {
  const resource = getRecord(grant, 'resource');
  const kind = getString(resource, 'kind');
  const actions = getArray(grant, 'actions');
  return kind !== undefined && (kind === 'global' || getString(resource, 'id') !== undefined) &&
    actions !== undefined && actions.every((action: Object): boolean => typeof action === 'string');
}

/** Session-only projection of the Host's remote access stream for archived row actions. */
export class DesktopArchivedSessionAccess {
  private owner: boolean = false;
  private ready: boolean = false;
  private readonly sessions = new Map<string, number>();

  allows(session: string, endpoint: string): boolean {
    const bit = archivedActionBit(endpoint);
    return !!session && bit !== 0 && this.ready && (this.owner || ((this.sessions.get(session) ?? 0) & bit) !== 0);
  }

  reset(): boolean {
    const changed = this.owner || this.sessions.size > 0;
    this.ready = false;
    this.owner = false;
    this.sessions.clear();
    return changed;
  }

  unavailable(): boolean {
    // Owner access does not depend on the stream after a valid owner baseline.
    return this.owner ? false : this.reset();
  }

  observe(frame: Object): boolean {
    const type = getString(frame, 'type');
    if (type === 'baseline') {
      const owner = getBoolean(frame, 'owner');
      const grants = getArray(frame, 'grants');
      if (owner === undefined || (!owner && (grants === undefined || !grants.every(validGrant)))) { return this.reset(); }
      this.reset();
      this.ready = true;
      this.owner = owner;
      if (!owner) {
        for (const grant of grants ?? []) { this.setSession(grant); }
      }
      return true;
    }
    if (!this.ready || this.owner) { return false; }
    if (type === 'upsert') { return this.setSession(getRecord(frame, 'grant')); }
    if (type === 'remove') {
      const resource = getRecord(frame, 'resource');
      const id = getString(resource, 'id');
      return getString(resource, 'kind') === 'session' && !!id && this.sessions.delete(id);
    }
    return false;
  }

  private setSession(grant?: Object): boolean {
    const resource = getRecord(grant, 'resource');
    const id = getString(resource, 'id');
    if (getString(resource, 'kind') !== 'session' || !id) { return false; }
    const actions = getArray(grant, 'actions');
    let bits = 0;
    if (actions !== undefined && actions.every((action: Object): boolean => typeof action === 'string')) {
      if (actions.includes(SESSION_RENAME_ENDPOINT)) { bits |= RENAME; }
      if (actions.includes(SESSION_FORK_ENDPOINT)) { bits |= FORK; }
    }
    if (bits === 0) { return this.sessions.delete(id); }
    if (this.sessions.get(id) === bits) { return false; }
    this.sessions.set(id, bits);
    return true;
  }
}
