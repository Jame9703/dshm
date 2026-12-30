/** 只生成 workspaceFiles 可用的相对路径。解析阶段不读文件、不调用系统链接服务。 */
import { getField, getNumber, getString, parseJson } from 'connection';

export interface MobileFileLink {
  path: string;
  /** 行号从 1 开始，0 表示没有行号。 */
  line: number;
}

function safeSegments(path: string): boolean {
  if (!path || path.length > 4096 || /[\\:?\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(path) ||
    /%[a-f0-9]{2}/i.test(path)) {
    return false;
  }
  for (const segment of path.split('/')) {
    if (!segment || segment === '.' || segment === '..' || segment !== segment.trim()) {
      return false;
    }
  }
  return true;
}

export function workspaceFile(path: string, workspace: string, line: number): MobileFileLink | undefined {
  const windows: boolean = /^[a-z]:[\\/]/i.test(workspace);
  let root: string = windows ? workspace.replace(/\\/g, '/') : workspace;
  let target: string = windows ? path.replace(/\\/g, '/') : path;
  if (root.endsWith('/')) {
    root = root.substring(0, root.length - 1);
  }
  // 必须是明确的绝对工作区，根目录、UNC、URI 和含上跳的根均不作为授权边界。
  if ((!windows && !root.startsWith('/')) || !safeSegments(root.substring(windows ? 3 : 1))) {
    return undefined;
  }
  if (target.startsWith('/') || /^[a-z]:\//i.test(target)) {
    if (!target.startsWith(root + '/')) {
      return undefined;
    }
    target = target.substring(root.length + 1);
  }
  if (target.startsWith('./')) {
    target = target.substring(2);
  }
  if (!safeSegments(target) || target === '~' || target.startsWith('~/')) {
    return undefined;
  }
  return { path: target, line: line };
}

/** 与 WebUI 一样支持 :行、:行:列、:起-止、#L起-L止，只把起始行交给阅读器。 */
export function resolveMobileFileLink(href: string, workspace: string): MobileFileLink | undefined {
  if (!href || href.length > 4096 || /[\x00-\x1f\x7f]/.test(href)) {
    return undefined;
  }
  let raw: string = href.trim();
  if (raw.startsWith('<') && raw.endsWith('>')) {
    raw = raw.substring(1, raw.length - 1);
  }
  // Markdown 中转义的井号是文件名的一部分。编码后的分隔符不可改变路径结构。
  raw = raw.replace(/\\#/g, '%23').replace(/\\([ ()\[\]])/g, '$1');
  if (/[?<>]/.test(raw) || /%(?:2f|5c|3a)/i.test(raw)) {
    return undefined;
  }
  const hash: number = raw.indexOf('#');
  let destination: string = hash < 0 ? raw : raw.substring(0, hash);
  const suffix: RegExpExecArray | null = hash < 0 ? /:(\d+)(?::\d+|-(\d+))?$/.exec(destination) : null;
  if (suffix !== null) {
    destination = destination.substring(0, destination.length - suffix[0].length);
  }
  const match: RegExpExecArray | null = hash < 0 ? suffix : /^L(\d+)(?:-L(\d+))?$/.exec(raw.substring(hash + 1));
  let line: number = 0;
  if (match !== null) {
    const first: number = Number(match[1]);
    const last: number = match[2] === undefined ? first : Number(match[2]);
    if (Number.isSafeInteger(first) && first >= 1 && Number.isSafeInteger(last) && last >= first) {
      line = first;
    }
  }
  try {
    const decoded: string = decodeURIComponent(destination);
    // 不把 scheme:数字 当作文件名。无扩展名的文件可使用 ./README:1 或 README#L1。
    if (suffix !== null && /^[a-z][a-z0-9+-]*$/i.test(decoded)) {
      return undefined;
    }
    return workspaceFile(decoded, workspace, line);
  } catch (err) {
    return undefined;
  }
}

/** 工具参数是原始文件系统路径，不按链接反解，也不接受任意命令行或输出文本。 */
export function resolveToolFileLink(toolName: string, args: string, workspace: string): MobileFileLink | undefined {
  if (toolName !== 'read' && toolName !== 'read_image' && toolName !== 'write' &&
    toolName !== 'edit' && toolName !== 'doc_read' && toolName !== 'doc_reveal') {
    return undefined;
  }
  const data: Object | undefined = parseJson(args);
  const path: string | undefined = getString(data, toolName === 'doc_read' || toolName === 'doc_reveal' ? 'path' : 'file_path');
  if (!path) {
    return undefined;
  }
  let line: number = 0;
  if (toolName === 'read') {
    const offset: number | undefined = getNumber(data, 'offset');
    if (getField(data, 'offset') === undefined) {
      line = 1;
    } else if (offset !== undefined && Number.isSafeInteger(offset) && offset > 0) {
      line = offset;
    } else {
      return undefined;
    }
  }
  return workspaceFile(path, workspace, line);
}

/**
 * 共享行内解析器取首个右括号为链接结束。只保护目标内部成对或转义的括号，
 * 其它格式仍交给原解析器。调用方跳过围栏，本函数跳过行内代码和转义标签。
 */
export function repairMobileLinkTargets(text: string): string {
  if (!text.includes('](')) {
    return text;
  }
  let result: string = '';
  let copied: number = 0;
  let label: boolean = false;
  for (let i: number = 0; i < text.length; i++) {
    const c: string = text.charAt(i);
    if (c === '\\') {
      i++;
    } else if (c === '\x60') {
      const end: number = text.indexOf('\x60', i + 1);
      if (end >= 0) { i = end; }
    } else if (c === '[') {
      label = true;
    } else if (label && c === ']' && text.charAt(i + 1) === '(') {
      label = false;
      let depth: number = 0;
      let pos: number = i + 2;
      for (; pos < text.length; pos++) {
        const ch: string = text.charAt(pos);
        if (ch === '\\') {
          pos++;
        } else if (ch === '(') {
          depth++;
        } else if (ch === ')') {
          if (depth === 0) { break; }
          depth--;
        }
      }
      if (pos >= text.length) { break; }
      const href: string = text.substring(i + 2, pos);
      if (href.includes(')') || href.includes('(')) {
        result += text.substring(copied, i + 2) + href.replace(/\\?\(/g, '%28').replace(/\\?\)/g, '%29');
        copied = pos;
      }
      i = pos;
    }
  }
  return copied === 0 ? text : result + text.substring(copied);
}
