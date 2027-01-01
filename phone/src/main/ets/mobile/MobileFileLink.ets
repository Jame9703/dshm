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
export function resolveMobileFileLink(href: string, workspace: string, documentPath: string = ''): MobileFileLink | undefined {
  if (!href || href.length > 4096 || /[\x00-\x1f\x7f]/.test(href)) {
    return undefined;
  }
  const hasDocument: boolean = documentPath.length > 0;
  let document: string = documentPath;
  if (document.startsWith('./')) {
    document = document.substring(2);
  }
  if (hasDocument && (document.length > 4096 || !safeSegments(document) ||
    document === '~' || document.startsWith('~/'))) {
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
    if (hasDocument) {
      if (!decoded) {
        return undefined;
      }
      if (!decoded.startsWith('/') && !/^[a-z]:[\\/]/i.test(decoded)) {
        if (/[\\:]/.test(decoded) || decoded === '~' || decoded.startsWith('~/')) {
          return undefined;
        }
        // 编码后的点段可伪装成相对路径，必须先按原始段拒绝。
        for (const segment of destination.split('/')) {
          if (segment.includes('%')) {
            const plain: string = decodeURIComponent(segment);
            if ((plain === '.' || plain === '..') && plain !== segment) {
              return undefined;
            }
          }
        }
        const parts: string[] = [];
        const slash: number = document.lastIndexOf('/');
        if (slash >= 0) {
          for (const segment of document.substring(0, slash).split('/')) {
            parts.push(segment);
          }
        }
        let firstSegment: boolean = true;
        for (const segment of decoded.split('/')) {
          if (!segment) {
            return undefined;
          }
          if (segment === '.') {
            if (!firstSegment) {
              return undefined;
            }
            firstSegment = false;
            continue;
          }
          firstSegment = false;
          if (segment === '..') {
            if (parts.length === 0) {
              return undefined;
            }
            parts.pop();
            continue;
          }
          parts.push(segment);
        }
        if (parts.length === 0) {
          return undefined;
        }
        const relative: string = parts.join('/');
        if (slash >= 0 && relative === document.substring(0, slash)) {
          return undefined;
        }
        return workspaceFile(relative, workspace, line);
      }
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

/** 模型偶尔将文件链接左括号写成【。只接受带扩展名且与相对路径末段相同的文件名。 */
function fullwidthLinkEnd(text: string, open: number): number {
  if (open > 0 && /[!！\[【]/.test(text.charAt(open - 1))) { return -1; }
  // 限定扫描范围，不在长回复中为每个中文括号复制整段余文。
  const candidate = text.slice(open + 1, open + 1 + 512 + 2 + 4096 + 1);
  const match = /^([^\[\]【】()]{1,512})\]\(([^()\[\]【】]{1,4096})\)/.exec(candidate);
  if (!match) { return -1; }
  const label = match[1];
  const target = match[2];
  if (label.lastIndexOf('.') <= 0 || !/\.[A-Za-z0-9]{1,8}$/.test(label) ||
    /[%!{}]/.test(label) || /[\\#<>?:*"|\x60]/.test(match[0])) { return -1; }
  // 允许空格、中文等编码，不能用转义引入分隔符或更改路径结构。
  if (/%(?!20|[89A-F][0-9A-F])/i.test(target)) { return -1; }
  try {
    const path = decodeURIComponent(target).replace(/^\.\//, '');
    if (!safeSegments(path) || path.startsWith('~/') ||
      /[\u200b-\u200f\u2060-\u206f\ufeff]/.test(path) ||
      path.slice(path.lastIndexOf('/') + 1) !== label) { return -1; }
    return open + match[0].length;
  } catch {
    return -1;
  }
}

function inlineCodeEnd(text: string, start: number): number {
  let run: number = 1;
  while (start + run < text.length && text.charAt(start + run) === '\x60') {
    run++;
  }
  let pos: number = start + run;
  while (pos < text.length) {
    const next: number = text.indexOf('\x60', pos);
    if (next < 0) {
      break;
    }
    let close: number = next + 1;
    while (close < text.length && text.charAt(close) === '\x60') {
      close++;
    }
    if (close - next === run) {
      return close - 1;
    }
    pos = close;
  }
  return start + run - 1;
}

/**
 * 共享行内解析器取首个右括号为链接结束。只保护目标内部成对或转义的括号，
 * 并保守修复模型常见的 【同名文件](同名文件) 畸形链接。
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
      i = inlineCodeEnd(text, i);
    } else if (c === '【') {
      if (!label) {
        const end: number = fullwidthLinkEnd(text, i);
        if (end >= 0) {
          result += text.substring(copied, i) + '[';
          copied = i + 1;
          i = end;
        }
      }
    } else if (c === '[') {
      label = true;
    } else if (c === ']') {
      if (label && text.charAt(i + 1) === '(') {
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
      } else {
        label = false;
      }
    }
  }
  return copied === 0 ? text : result + text.substring(copied);
}
