import { url } from '@kit.ArkTS';

const GIT_ADDRESS = new RegExp('^git\\+(?:https|ssh)://');
const GITHUB_SSH = new RegExp('^git@github\\.com:([^\\s?#]+)$', 'i');
const GITHUB_REPOSITORY = new RegExp('^/[\\w.-]+/[\\w.-]+/?$');
const REPOSITORY_SUFFIX = new RegExp('\\.git/?$');
const SSH_USER = new RegExp('^[A-Za-z0-9_][A-Za-z0-9_.-]*$');
const ADDRESS_EXTRAS = new RegExp('[\\s\\\\]');
const PATH_EXTRAS = new RegExp('[\\x00-\\x1f\\x7f\\\\]');
const REF_EXTRAS = new RegExp('[\\x00-\\x20\\x7f~^:?*\\[\\\\]');
const COMMIT = new RegExp('^[0-9a-f]{40}$', 'i');
const DEFAULT_INDEX_PATH: string = 'index.json';

export function isDesktopMarketGitSource(input: string): boolean {
  const address = input.trim();
  if (GIT_ADDRESS.test(address) || address.startsWith('ssh://') || GITHUB_SSH.test(address)) { return true; }
  try {
    const parsed = url.URL.parseURL(address);
    if (parsed.protocol !== 'https:' || parsed.hostname === 'raw.githubusercontent.com') { return false; }
    return parsed.host === 'github.com' ? GITHUB_REPOSITORY.test(parsed.pathname) : REPOSITORY_SUFFIX.test(parsed.pathname);
  } catch (_) {
    return false;
  }
}

function validIndexPath(value: string): boolean {
  return !PATH_EXTRAS.test(value) &&
    !value.split('/').some((part: string): boolean => !part || part === '.' || part === '..');
}

function validIndexRef(value: string): boolean {
  return !REF_EXTRAS.test(value) && value !== '@' && value !== 'HEAD' && !value.startsWith('-') &&
    !value.includes('..') && !value.includes('@{') && !value.endsWith('.') &&
    !value.split('/').some((part: string): boolean => !part || part.startsWith('.') || part.endsWith('.lock'));
}

function desktopGitMarketIndexSource(address: string, path: string, ref: string): string | undefined {
  const shorthand = GITHUB_SSH.exec(address);
  const repository = shorthand === null ? (address.startsWith('git+') ? address.slice(4) : address) :
    `ssh://git@github.com/${shorthand[1]}`;
  const remote = url.URL.parseURL(repository);
  const options = remote.searchParams;
  if (path) { options.set('path', path); }
  if (ref) { options.set('ref', ref); }

  const ssh = remote.protocol === 'ssh:';
  if (!GIT_ADDRESS.test('git+' + remote.href) || remote.href.includes('#') || remote.password ||
    (ssh ? !SSH_USER.test(remote.username) : !!remote.username) || !remote.hostname ||
    !remote.pathname || remote.pathname === '/' || ADDRESS_EXTRAS.test(remote.href)) {
    return undefined;
  }
  if (remote.host === 'github.com') {
    if (!GITHUB_REPOSITORY.test(remote.pathname)) { return undefined; }
    const pathname = remote.pathname.endsWith('/') ? remote.pathname.slice(0, -1) : remote.pathname;
    remote.pathname = pathname.endsWith('.git') ? pathname : pathname + '.git';
  }
  const indexPath = options.get('path') ?? DEFAULT_INDEX_PATH;
  const indexRef = options.get('ref') ?? undefined;
  let hasExtra = false;
  options.forEach((_value: string, key: string): void => {
    if (key !== 'path' && key !== 'ref') { hasExtra = true; }
  });
  if (hasExtra || options.getAll('path').length > 1 || options.getAll('ref').length > 1 ||
    !validIndexPath(indexPath) || (indexRef !== undefined && !validIndexRef(indexRef))) {
    return undefined;
  }
  remote.search = '';
  if (indexPath !== DEFAULT_INDEX_PATH) { remote.searchParams.set('path', indexPath); }
  if (indexRef !== undefined) { remote.searchParams.set('ref', COMMIT.test(indexRef) ? indexRef.toLowerCase() : indexRef); }
  return 'git+' + remote.href;
}

export function desktopMarketIndexSource(input: string, path: string, ref: string): string | undefined {
  const address = input.trim();
  try {
    if (isDesktopMarketGitSource(address)) { return desktopGitMarketIndexSource(address, path.trim(), ref.trim()); }
    const parsed = url.URL.parseURL(address);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password ||
      parsed.href.includes('#')) { return undefined; }
    return parsed.href;
  } catch (_) {
    return undefined;
  }
}
