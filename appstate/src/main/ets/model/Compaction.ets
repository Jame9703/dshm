/**
 * .52 上下文压缩摘要读取辅助（仅元数据校验与文本块提取）。
 *
 * 不缓存、不记录、不写入轨迹；任何摘要内容只作为调用方返回值。
 */

import { getArray, getField, getNumber, getRecord, getString, isRecord } from 'connection';

/**
 * 由正式 `session/page` 端点名推导同族 `session/events` 端点名。
 * dshcompat 未导出独立常量，这里避免在 appstate 内出现上游端点字面量。
 */
export function compactionSummaryEndpoint(pageEndpoint: string): string {
  const cut: number = pageEndpoint.lastIndexOf('/');
  if (cut <= 0 || cut === pageEndpoint.length - 1) {
    return '';
  }
  return pageEndpoint.substring(0, cut) + '/events';
}

/**
 * 从 `session/events` 回包中提取指定 seq 的摘要 Markdown。
 * 仅接受 compaction/summary、seq 与 compactionId 均匹配、summary 全为合法 text 块的结果；
 * 其它事件、伪造 id/seq、畸形块或空文本一律返回空串。
 */
export function compactionSummaryText(value: Object | undefined, id: string, seq: number): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (id.length === 0 || id.length > 256 || /[\s\u0000-\u001f\u007f-\u009f]/.test(id)) {
    return '';
  }
  if (!Number.isSafeInteger(seq) || seq < 0) {
    return '';
  }
  const records: Object[] | undefined = getArray(value, 'records');
  if (records === undefined) {
    return '';
  }
  for (let i = 0; i < records.length; i++) {
    const entry: Object = records[i];
    const event: Object | undefined = getRecord(entry, 'event');
    if (event === undefined) {
      continue;
    }
    const eventSeq: number | undefined = getNumber(event, 'seq');
    if (eventSeq !== seq) {
      continue;
    }
    if (getString(event, 'type') !== 'compaction/summary') {
      return '';
    }
    const data: Object | undefined = getRecord(event, 'data');
    if (data === undefined) {
      return '';
    }
    if (getString(data, 'compactionId') !== id) {
      return '';
    }
    const blocks: Object[] | undefined = getArray(data, 'summary');
    if (blocks === undefined) {
      return '';
    }
    const parts: string[] = [];
    for (let j = 0; j < blocks.length; j++) {
      const block: Object = blocks[j];
      if (!isRecord(block)) {
        return '';
      }
      const kindField: Object | undefined = getField(block, 'type');
      if (kindField === undefined) {
        return '';
      }
      const kind: string | undefined = getString(block, 'type');
      if (kind === undefined || kind.trim().length === 0) {
        return '';
      }
      if (kind !== 'text') {
        continue;
      }
      const text: string | undefined = getString(block, 'text');
      if (text === undefined) {
        return '';
      }
      parts.push(text);
    }
    const markdown: string = parts.join('');
    return markdown.trim().length === 0 ? '' : markdown;
  }
  return '';
}