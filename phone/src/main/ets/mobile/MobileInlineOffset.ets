import type { MdSpan } from 'appstate';

/**
 * 把 `raw` 中 UTF16 下标 `offset` 映射到 parseInline 结果 `spans` 渲染后的可见 UTF16 下标。
 * 语法标记、链接目标、超限或与传入 spans 不一致时返回 -1。
 */
export function inlineVisibleOffset(raw: string, spans: MdSpan[], offset: number): number {
  if (raw.length > 131072 || offset < 0 || offset >= raw.length || offset % 1 !== 0) {
    return -1;
  }
  const firstCode: number = raw.charCodeAt(offset);
  if (firstCode >= 0xDC00 && firstCode <= 0xDFFF && offset > 0) {
    const prev: number = raw.charCodeAt(offset - 1);
    if (prev >= 0xD800 && prev <= 0xDBFF) {
      return -1;
    }
  }
  let spanIdx: number = 0;
  let spanUsed: number = 0;
  let totalVis: number = 0;
  let mapped: number = -1;
  let plain: string = '';
  let plainTarget: number = -1;

  const emit = (text: string, bold: boolean, italic: boolean, isCode: boolean,
    strike: boolean, href: string): boolean => {
    const len: number = text.length;
    if (len === 0) {
      return true;
    }
    if (spanIdx >= spans.length) {
      return false;
    }
    const cur: MdSpan = spans[spanIdx];
    if (cur.bold !== bold || cur.italic !== italic || cur.code !== isCode
      || cur.strike !== strike) {
      return false;
    }
    if (!bold && !italic && !isCode && !strike && cur.href !== href) {
      return false;
    }
    if (spanUsed + len > cur.text.length) {
      return false;
    }
    for (let k: number = 0; k < len; k++) {
      if (cur.text.charAt(spanUsed + k) !== text.charAt(k)) {
        return false;
      }
    }
    spanUsed += len;
    if (spanUsed === cur.text.length) {
      spanIdx++;
      spanUsed = 0;
    }
    totalVis += len;
    return true;
  };

  const flushPlain = (): boolean => {
    if (plain.length === 0) {
      return true;
    }
    if (plainTarget >= 0 && mapped < 0) {
      mapped = totalVis + plainTarget;
    }
    const text: string = plain;
    plain = '';
    plainTarget = -1;
    return emit(text, false, false, false, false, '');
  };

  let mayLink = true;
  let i: number = 0;
  const n: number = raw.length;
  while (i < n) {
    const c: string = raw.charAt(i);
    // 仅 ASCII 标点可被反斜杠转义，保留命令参数和路径中的字面反斜杠。
    if (c === '\\' && i + 1 < n && /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(raw.charAt(i + 1))) {
      if (offset === i + 1) {
        plainTarget = plain.length;
      }
      plain += raw.charAt(i + 1);
      i += 2;
      continue;
    }
    if (c === '`') {
      const close: number = raw.indexOf('`', i + 1);
      if (close > i) {
        if (!flushPlain()) {
          return -1;
        }
        const start: number = i + 1;
        if (offset >= start && offset < close && mapped < 0) {
          mapped = totalVis + offset - start;
        }
        if (!emit(raw.substring(start, close), false, false, true, false, '')) {
          return -1;
        }
        i = close + 1;
        continue;
      }
    }
    if (c === '[' && mayLink) {
      const mid: number = raw.indexOf('](', i + 1);
      const close: number = mid > 0 ? raw.indexOf(')', mid + 2) : -1;
      if (close < 0) { mayLink = false; }
      if (mid > 0 && close > mid) {
        if (!flushPlain()) {
          return -1;
        }
        const start: number = i + 1;
        if (offset >= start && offset < mid && mapped < 0) {
          mapped = totalVis + offset - start;
        }
        if (!emit(raw.substring(start, mid), false, false, false, false,
          raw.substring(mid + 2, close))) {
          return -1;
        }
        i = close + 1;
        continue;
      }
    }
    if ((c === '*' || c === '_') && raw.charAt(i + 1) === c) {
      const marker: string = c + c;
      const close: number = raw.indexOf(marker, i + 2);
      if (close > i + 1) {
        if (!flushPlain()) {
          return -1;
        }
        const start: number = i + 2;
        if (offset >= start && offset < close && mapped < 0) {
          mapped = totalVis + offset - start;
        }
        if (!emit(raw.substring(start, close), true, false, false, false, '')) {
          return -1;
        }
        i = close + 2;
        continue;
      }
    }
    if (c === '~' && raw.charAt(i + 1) === '~') {
      const close: number = raw.indexOf('~~', i + 2);
      if (close > i + 1) {
        if (!flushPlain()) {
          return -1;
        }
        const start: number = i + 2;
        if (offset >= start && offset < close && mapped < 0) {
          mapped = totalVis + offset - start;
        }
        if (!emit(raw.substring(start, close), false, false, false, true, '')) {
          return -1;
        }
        i = close + 2;
        continue;
      }
    }
    if (c === '*' || c === '_') {
      const close: number = raw.indexOf(c, i + 1);
      const inner: string = close > i + 1 ? raw.substring(i + 1, close) : '';
      if (inner.length > 0 && inner.trim().length > 0 && inner.indexOf(' ') !== 0) {
        if (!flushPlain()) {
          return -1;
        }
        const start: number = i + 1;
        if (offset >= start && offset < close && mapped < 0) {
          mapped = totalVis + offset - start;
        }
        if (!emit(inner, false, true, false, false, '')) {
          return -1;
        }
        i = close + 1;
        continue;
      }
    }
    if (offset === i) {
      plainTarget = plain.length;
    }
    plain += c;
    i++;
  }
  if (!flushPlain()) {
    return -1;
  }
  if (spanIdx !== spans.length || spanUsed !== 0) {
    return -1;
  }
  return mapped;
}
