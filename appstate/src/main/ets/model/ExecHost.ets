/**
 * 工具执行主机选项（exec-host）的纯投影与校验。
 *
 * 语义边界：只描述「后续工具调用在哪一端、哪个目录执行」，与会话宿主、工作区、差异和终端无关；
 * 这些内容仍留在会话原本所在的宿主。远端返回的字段必须逐项校验，畸形数据不得渲染或提交。
 */
import { getArray, getBoolean, getRecord, getString } from 'connection';

export interface ExecHostEntry {
  handle: string;
  name: string;
}

export interface ExecHostSelection {
  host: string;
  cwd: string;
}

export interface ExecHostState {
  hosts: ExecHostEntry[];
  selection: ExecHostSelection | undefined;
}

export interface ExecHostDir {
  name: string;
  path: string;
  hidden: boolean;
}

export interface ExecHostListing {
  path: string;
  root: string;
  home: string;
  crumbs: ExecHostDir[];
  dirs: ExecHostDir[];
  truncated: boolean;
}

/** 本机不是远端宿主列表中的句柄；selection 为空即本机执行。 */
export const EXEC_HOST_LOCAL: string = '';

const CONTROL_CHARS: RegExp = /[\x00-\x1f\x7f]/;

function cleanText(value: string | undefined, maxLength: number): string {
  if (value === undefined || value.length === 0 || value.length > maxLength) {
    return '';
  }
  if (CONTROL_CHARS.test(value)) {
    return '';
  }
  return value;
}

export function parseExecHostSelection(raw: Object | null | undefined): ExecHostSelection | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const host: string = cleanText(getString(raw, 'host'), 256);
  const cwd: string = cleanText(getString(raw, 'cwd'), 4096);
  if (host === '' || cwd === '') {
    return undefined;
  }
  return { host, cwd };
}

export function parseExecHostState(raw: Object | null | undefined): ExecHostState | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const rows: Object[] | undefined = getArray(raw, 'hosts');
  if (rows === undefined || rows.length > 256) {
    return undefined;
  }
  const hosts: ExecHostEntry[] = [];
  for (let i = 0; i < rows.length; i++) {
    const handle: string = cleanText(getString(rows[i], 'handle'), 256);
    const name: string = cleanText(getString(rows[i], 'displayName'), 256);
    if (handle === '' || name === '') {
      return undefined;
    }
    if (hosts.some((item: ExecHostEntry): boolean => item.handle === handle)) {
      return undefined;
    }
    hosts.push({ handle: handle, name: name });
  }
  const rawSelection: Object | undefined = getRecord(raw, 'selection');
  let selection: ExecHostSelection | undefined = undefined;
  if (rawSelection !== undefined) {
    selection = parseExecHostSelection(rawSelection);
    if (selection === undefined) {
      return undefined;
    }
  }
  return { hosts: hosts, selection: selection };
}

function parseExecHostDir(raw: Object): ExecHostDir | undefined {
  const name: string = cleanText(getString(raw, 'name'), 1024);
  const path: string = cleanText(getString(raw, 'path'), 4096);
  const hidden: boolean | undefined = getBoolean(raw, 'hidden');
  if (name === '' || path === '' || hidden === undefined) {
    return undefined;
  }
  return { name: name, path: path, hidden: hidden };
}

export function parseExecHostListing(raw: Object | null | undefined): ExecHostListing | undefined {
  if (raw === null || raw === undefined) {
    return undefined;
  }
  const path: string = cleanText(getString(raw, 'path'), 4096);
  const root: string = cleanText(getString(raw, 'root'), 4096);
  const home: string = cleanText(getString(raw, 'home'), 4096);
  const crumbsRaw: Object[] | undefined = getArray(raw, 'crumbs');
  const dirsRaw: Object[] | undefined = getArray(raw, 'directories');
  const truncated: boolean | undefined = getBoolean(raw, 'truncated');
  if (path === '' || root === '' || home === '' || crumbsRaw === undefined || dirsRaw === undefined ||
    truncated === undefined || crumbsRaw.length > 256 || dirsRaw.length > 4096) {
    return undefined;
  }
  const crumbs: ExecHostDir[] = [];
  for (let i = 0; i < crumbsRaw.length; i++) {
    const crumb: ExecHostDir | undefined = parseExecHostDir(crumbsRaw[i]);
    if (crumb === undefined) {
      return undefined;
    }
    crumbs.push(crumb);
  }
  if (crumbs.length === 0 || crumbs[crumbs.length - 1].path !== path) {
    return undefined;
  }
  const dirs: ExecHostDir[] = [];
  for (let i = 0; i < dirsRaw.length; i++) {
    const dir: ExecHostDir | undefined = parseExecHostDir(dirsRaw[i]);
    if (dir === undefined) {
      return undefined;
    }
    dirs.push(dir);
  }
  return {
    path: path, root: root, home: home, crumbs: crumbs, dirs: dirs, truncated: truncated
  };
}

/** 把上游错误码归为可本地化的有限分支；未知码统一为 failed，不直接展示服务端文本。 */
export function execHostFailure(code: string): string {
  if (code === 'execHostOption/unknown-host') {
    return 'unknown-host';
  }
  if (code === 'execHostOption/not-a-directory') {
    return 'not-directory';
  }
  if (code === 'execHostOption/unavailable') {
    return 'unavailable';
  }
  if (code === 'execHostOption/refused') {
    return 'refused';
  }
  return 'failed';
}
