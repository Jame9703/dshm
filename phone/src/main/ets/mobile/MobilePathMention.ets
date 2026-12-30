/**
 * 识别用户正文中的 @路径 / @"带空格路径" 候选，只做纯函数归一化，不探测文件系统。
 * 规则与 .52 dsh-client-ui-reference 的 user-text-rules 对齐：
 * 空白边界、未闭引号不识别、尾部标点剥离、目录以 / 结尾；session 标签优先。
 */
import { workspaceFile } from './MobileFileLink';
import { normalizeReferenceLabels } from './MobileReferenceText';

export interface PathMention {
  start: number;
  end: number;
  path: string;
  folder: boolean;
}

const MAX_TEXT_LENGTH: number = 32768;
const MAX_MENTIONS: number = 12;
function isWhitespace(ch: string): boolean {
  return /\s/.test(ch);
}

function isTrailingPunctuation(ch: string): boolean {
  return /[.,;:!?，。；：！？]/.test(ch);
}

/** 命中 session 标签时返回标签长度，否则返回 0。 */
function labelMatch(text: string, from: number, labels: string[]): number {
  for (let i: number = 0; i < labels.length; i++) {
    const label: string = labels[i];
    if (from + label.length <= text.length && text.startsWith(label, from)) {
      return label.length;
    }
  }
  return 0;
}

function mentionResult(start: number, end: number, rawPath: string, root: string): PathMention | undefined {
  if (rawPath.length === 0) {
    return undefined;
  }
  const folder: boolean = rawPath.endsWith('/');
  const candidate: string = folder ? rawPath.substring(0, rawPath.length - 1) : rawPath;
  if (candidate.length === 0) {
    return undefined;
  }
  // workspaceFile 拒绝工作区外、URI(scheme/编码)、上跳与非法控制字符，并归一化为相对路径。
  const link = workspaceFile(candidate, root, 0);
  if (link === undefined) {
    return undefined;
  }
  return { start: start, end: end, path: link.path, folder: folder };
}

/**
 * 线性扫描正文，返回最多 12 个已归一化到工作区的路径提及。
 * 不处理掩码、引文或代码块，由父控件决定是否调用。
 */
export function pathMentions(text: string, root: string, labels: string[]): PathMention[] {
  const out: PathMention[] = [];
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT_LENGTH) {
    return out;
  }
  const safe: string[] = normalizeReferenceLabels(labels);
  const length: number = text.length;
  let i: number = 0;
  while (i < length && out.length < MAX_MENTIONS) {
    const at: number = text.indexOf('@', i);
    if (at < 0) {
      break;
    }
    i = at + 1;
    if (at > 0 && !isWhitespace(text.charAt(at - 1))) {
      continue;
    }
    const labelLength: number = labelMatch(text, at + 1, safe);
    if (labelLength > 0) {
      i = at + 1 + labelLength;
      continue;
    }
    if (text.charAt(at + 1) === '"') {
      let close: number = at + 2;
      while (close < length) {
        const ch: string = text.charAt(close);
        if (ch === '"') {
          break;
        }
        if (ch === '\n' || ch === '\r') {
          close = -1;
          break;
        }
        close++;
      }
      if (close < 0 || close >= length) {
        continue;
      }
      if (close === at + 2) {
        i = close + 1;
        continue;
      }
      const rawPath: string = text.substring(at + 2, close);
      const mentioned: PathMention | undefined = mentionResult(at, close + 1, rawPath, root);
      if (mentioned !== undefined) {
        out.push(mentioned);
      }
      i = close + 1;
      continue;
    }
    let end: number = at + 1;
    while (end < length && !isWhitespace(text.charAt(end))) {
      end++;
    }
    while (end > at + 1 && isTrailingPunctuation(text.charAt(end - 1))) {
      end--;
    }
    if (end - at <= 1) {
      i = end > at + 1 ? end : at + 1;
      continue;
    }
    const rawPath: string = text.substring(at + 1, end);
    const mentioned: PathMention | undefined = mentionResult(at, end, rawPath, root);
    if (mentioned !== undefined) {
      out.push(mentioned);
    }
    i = end;
  }
  return out;
}
