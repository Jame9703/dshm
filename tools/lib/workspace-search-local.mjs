/* Local bounded workspace name/path search: no subprocess, no writes, no content reads except ignore rules. */
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { compileIgnoreRules } from './dshm-workspace-ignore.mjs';
const VCS = new Set(['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']);
const MAX_IGNORE_FILES = 256;
const MAX_IGNORE_BYTES = 256 * 1024;
const UNAVAILABLE = Symbol('unavailable');
const fold = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
function limits(spec) {
  const pick = (value, fallback, max = Number.MAX_SAFE_INTEGER) =>
    Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), max) : fallback;
  return { maxResults: pick(spec.maxResults, 512), maxEntries: pick(spec.maxEntries, 100000), timeoutMs: pick(spec.timeoutMs, 30000, 2147483647) };
}
function exclusions(values) {
  const names = new Set();
  const paths = new Set();
  for (const raw of Array.isArray(values) ? values : []) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.includes('\0') || raw.includes('\\')) continue;
    const value = raw.endsWith('/') ? raw.slice(0, -1) : raw;
    if (value.length === 0 || value.startsWith('/') || isAbsolute(value) || /^[a-z]:/iu.test(value)) continue;
    const parts = value.split('/');
    if (parts.some(part => part.length === 0 || part === '.' || part === '..' || /[\u0000-\u001f\u007f]/u.test(part))) continue;
    if (parts.length === 1) names.add(fold(value)); else paths.add(fold(value));
  }
  return { names, paths };
}
async function readIgnore(state, abs, dirRel, name, signal) {
  signal.throwIfAborted();
  const target = join(abs, name);
  let info;
  try { info = await lstat(target); } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    state.incomplete = true;
    return UNAVAILABLE;
  }
  if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_IGNORE_BYTES) { state.incomplete = true; return UNAVAILABLE; }
  if (++state.ignoreFiles > MAX_IGNORE_FILES) { state.incomplete = true; return UNAVAILABLE; }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let handle;
  try { handle = await open(target, flags); } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    state.incomplete = true;
    return UNAVAILABLE;
  }
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino ||
        opened.size > MAX_IGNORE_BYTES || await realpath(target) !== target) {
      state.incomplete = true;
      return UNAVAILABLE;
    }
    const buffer = Buffer.allocUnsafe(opened.size + 1);
    let total = 0;
    while (total < buffer.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total !== opened.size) { state.incomplete = true; return UNAVAILABLE; }
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, total));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    state.incomplete = true;
    return UNAVAILABLE;
  } finally {
    await handle.close().catch(() => {});
  }
}
async function loadRules(state, respect, abs, dirRel, parent, signal) {
  if (!respect) return [];
  const rules = parent.slice();
  for (const name of ['.gitignore', '.ignore']) {
    const text = await readIgnore(state, abs, dirRel, name, signal);
    if (text === UNAVAILABLE) return null;
    if (text === null) continue;
    let predicate;
    try { predicate = compileIgnoreRules(text, dirRel); } catch { predicate = null; }
    if (typeof predicate !== 'function') { state.incomplete = true; return null; }
    rules.push(predicate);
  }
  return rules;
}
function ignoredBy(state, rules, rel, isDirectory) {
  for (let index = rules.length - 1; index >= 0; index--) {
    const predicate = rules[index];
    let verdict;
    try { verdict = predicate(rel, isDirectory); } catch {
      state.incomplete = true;
      return true;
    }
    if (verdict === true) return true;
    if (verdict === false) return false;
  }
  return false;
}
export async function searchLocalWorkspace(spec, signal) {
  if (!spec || typeof spec !== 'object') throw new TypeError('search spec must be an object');
  const query = typeof spec.query === 'string' ? spec.query.trim() : '';
  if (query.length === 0 || /[\u0000]/u.test(query)) throw new Error('query must not be blank');
  const cwd = spec.cwd;
  if (typeof cwd !== 'string' || cwd.length === 0 || cwd.includes('\0') || !isAbsolute(cwd)) throw new Error('workspace root must be an absolute path');
  if (signal?.aborted) signal.throwIfAborted();
  const root = await realpath(cwd);
  if (join(root, '..') === root) throw new Error('A workspace directory is required');
  const rootInfo = await stat(root);
  if (!rootInfo.isDirectory()) throw new Error('workspace root is not a directory');
  const { maxResults, maxEntries, timeoutMs } = limits(spec);
  const includeHidden = spec.includeHidden === true;
  const respect = spec.respectGitignore === true;
  const { names: excludedNames, paths: excludedPaths } = exclusions(spec.excludedPaths);
  for (const vcs of VCS) excludedNames.add(fold(vcs));
  const needle = query.toLowerCase();
  const byPath = query.includes('/');
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('Workspace file search timed out; narrow the workspace or increase search.timeoutMs')), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const state = { incomplete: false, ignoreFiles: 0 };
  const matches = new Map();
  const admit = (path, type) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    if ((byPath ? path : name).toLowerCase().includes(needle)) matches.set(path, { path, type });
  };
  const scan = async () => {
    combined.throwIfAborted();
    const queue = [{ abs: root, rel: '', rules: [] }];
    let listed = 0;
    let stopped = false;
    for (let index = 0; index < queue.length && !stopped; index++) {
      combined.throwIfAborted();
      const current = queue[index];
      let entries;
      try {
        if (await realpath(current.abs) !== current.abs) { state.incomplete = true; continue; }
        entries = await readdir(current.abs, { withFileTypes: true });
        if (await realpath(current.abs) !== current.abs) { state.incomplete = true; continue; }
      } catch (error) {
        if (combined.aborted) combined.throwIfAborted();
        if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) continue;
        state.incomplete = true;
        continue;
      }
      if (respect && entries.some(entry => entry.name === '.gitignore' || entry.name === '.ignore')) {
        current.rules = await loadRules(state, respect, current.abs, current.rel, current.rules, combined);
        if (current.rules === null) continue;
      }
      entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
      for (const entry of entries) {
        combined.throwIfAborted();
        const name = entry.name;
        if (typeof name !== 'string' || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) continue;
        if (excludedNames.has(fold(name))) continue;
        const rel = current.rel ? current.rel + '/' + name : name;
        if (excludedPaths.has(fold(rel))) continue;
        if (!includeHidden && name.startsWith('.')) continue;
        if (rel.length > 4096 || rel.split('/').length > 256) { state.incomplete = true; continue; }
        const full = join(current.abs, name);
        const away = relative(root, full);
        if (away.length === 0 || away === '..' || away.startsWith('..' + sep) || isAbsolute(away)) continue;
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (ignoredBy(state, current.rules, rel, true)) continue;
          if (queue.length >= 100000) { state.incomplete = true; continue; }
          queue.push({ abs: full, rel, rules: current.rules });
        } else if (entry.isFile()) {
          if (ignoredBy(state, current.rules, rel, false)) continue;
          if (listed === maxEntries) { stopped = true; break; }
          listed += 1;
          admit(rel, 'file');
          for (let end = rel.lastIndexOf('/'); end !== -1; end = rel.lastIndexOf('/', end - 1)) admit(rel.slice(0, end), 'directory');
        }
      }
    }
    const sorted = [...matches.values()].sort((left, right) => {
      const depth = left.path.split('/').length - right.path.split('/').length;
      return depth || (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
    });
    return { matches: sorted.slice(0, maxResults), truncated: sorted.length > maxResults, incomplete: state.incomplete || stopped };
  };
  let onAbort;
  try {
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(combined.reason);
      if (combined.aborted) onAbort(); else combined.addEventListener('abort', onAbort, { once: true });
    });
    return await Promise.race([scan(), cancelled]);
  } finally {
    clearTimeout(timer);
    if (onAbort) combined.removeEventListener('abort', onAbort);
  }
}
