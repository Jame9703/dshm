import { workbookDisplay } from './MobileWorkbookFormat';
import { embeddedImageRatio } from './MobileHtmlImage';
import { taskpool, util } from '@kit.ArkTS';
import { getArray } from 'connection';
import { OfficeArchive, attribute, children, localName, valueOfNode } from './MobileOfficeArchive';

export interface OfficePicture {
  source: string;
  ratio: number;
}

export interface ChartBar {
  start: number;
  width: number;
  series: number;
}

export interface OfficeBlock {
  bars?: ChartBar[];
  pictures?: OfficePicture[];
  kind: string;
  title: string;
  text: string;
  number: number;
  columns?: string[];
  notices?: string[];
}

function wordAttribute(node: Object, name: string): string {
  return attribute(node, 'w:' + name) || attribute(node, name);
}

function descendants(node: Object, depth: number): Object[] {
  if (depth > 48) { throw new Error('limit'); }
  return getArray(node, '_elements') ?? [];
}

function collectDrawing(node: Object, ids: string[], depth: number): void {
  if (ids.length >= 32 || depth > 24) { return; }
  const tag = localName(node);
  if (tag === 'chart') {
    const id = attribute(node, 'r:id') || attribute(node, 'id');
    if (id) { ids.push('#chart:' + id); }
    return;
  }
  if (tag === 'blip' || tag === 'imagedata') {
    const key = tag === 'blip' ? 'embed' : 'id';
    const id = attribute(node, 'r:' + key) || attribute(node, key);
    if (id) { ids.push(id); }
    return;
  }
  for (const child of descendants(node, depth)) { collectDrawing(child, ids, depth + 1); }
}

function textRuns(node: Object, depth: number, ids?: string[]): string {
  let text = '';
  for (const item of descendants(node, depth)) {
    const tag = localName(item);
    if (ids && (tag === 'drawing' || tag === 'pict')) { collectDrawing(item, ids, 0); }
    else if (tag === 't') { text += valueOfNode(item); }
    else if (tag === 'tab') { text += '\t'; }
    else if (tag === 'br' || tag === 'cr') { text += '\n'; }
    else if (tag === 'r' || tag === 'hyperlink' || tag === 'sdt' || tag === 'sdtContent' ||
      tag === 'ins' || tag === 'fld' || tag === 'fldSimple' || tag === 'smartTag') {
      const props = children(item, 'rPr')[0];
      const hidden = children(props, 'vanish')[0];
      if (hidden && !['0', 'false', 'off'].includes(wordAttribute(hidden, 'val'))) { continue; }
      text += textRuns(item, depth + 1, ids);
    }
  }
  return text;
}

function tableColumns(row: Object, ids?: string[]): string[] {
  const columns: string[] = [];
  for (const cell of children(row, 'tc')) {
    const paragraphs = children(cell, 'p').concat(children(children(cell, 'txBody')[0], 'p'));
    columns.push(paragraphs.map((p: Object): string => textRuns(p, 0, ids)).join('\n').trim());
  }
  return columns;
}

interface FlowToken {
  text: string;
  ids: string[];
}

function pushFlowText(tokens: FlowToken[], text: string): void {
  if (!text) { return; }
  const last = tokens.length ? tokens[tokens.length - 1] : undefined;
  if (last && last.ids.length === 0) {
    last.text += text;
  } else {
    tokens.push({ text: text, ids: [] });
  }
}

function pushFlowIds(tokens: FlowToken[], ids: string[]): void {
  if (ids.length) { tokens.push({ text: '', ids: ids }); }
}

function flowTokens(node: Object, depth: number, tokens: FlowToken[]): void {
  if (depth > 48) { throw new Error('limit'); }
  for (const item of descendants(node, depth)) {
    const tag = localName(item);
    if (tag === 'drawing' || tag === 'pict') {
      const ids: string[] = [];
      collectDrawing(item, ids, 0);
      pushFlowIds(tokens, ids);
      collectTextBoxes(item, tokens, 0);
    } else if (tag === 'txbxContent') {
      flowTokens(item, depth + 1, tokens);
    } else if (tag === 't') {
      pushFlowText(tokens, valueOfNode(item));
    } else if (tag === 'tab') {
      pushFlowText(tokens, '\t');
    } else if (tag === 'br' || tag === 'cr') {
      pushFlowText(tokens, '\n');
    } else if (tag === 'r' || tag === 'hyperlink' || tag === 'sdt' || tag === 'sdtContent' ||
      tag === 'ins' || tag === 'fld' || tag === 'fldSimple' || tag === 'smartTag') {
      if (tag === 'r') {
        const props = children(item, 'rPr')[0];
        const hidden = children(props, 'vanish')[0];
        if (hidden && !['0', 'false', 'off'].includes(wordAttribute(hidden, 'val'))) { continue; }
      }
      flowTokens(item, depth + 1, tokens);
    }
  }
}

function collectTextBoxes(node: Object, tokens: FlowToken[], depth: number): void {
  if (depth > 24) { return; }
  for (const item of descendants(node, depth)) {
    const tag = localName(item);
    if (tag === 'txbxContent') {
      flowTokens(item, 0, tokens);
    } else if (tag !== 't') {
      collectTextBoxes(item, tokens, depth + 1);
    }
  }
}

function flowText(node: Object): string {
  const tokens: FlowToken[] = [];
  flowTokens(node, 0, tokens);
  let text = '';
  for (const token of tokens) {
    if (!token.ids.length) { text += token.text; }
  }
  return text;
}

function notesText(node: Object): string {
  const parts: string[] = [];
  for (const p of children(node, 'p')) {
    const text = flowText(p).trim();
    if (text) { parts.push(text); }
  }
  return parts.join('\n').trim();
}

async function appendWordPart(archive: OfficeArchive, output: Blocks, part: string, rootTag: string,
  childTag: string, kind: string): Promise<void> {
  if (!archive.has(part)) { return; }
  try {
    const doc = await archive.part(part, rootTag);
    const items = childTag === 'p' ? [doc] : children(doc, childTag);
    for (const item of items) {
      if (childTag === 'footnote' || childTag === 'endnote') {
        const type = wordAttribute(item, 'type');
        if (type && type !== 'normal') { continue; }
      }
      const text = notesText(item).trim();
      if (text) { output.add(kind, '', text.slice(0, 4096)); }
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'limit') { throw err; }
  }
}

// 脚注、尾注、批注与页眉页脚是独立部件，按关系显式读取并保持文字，不联网也不解析外部链接。
async function wordExtras(archive: OfficeArchive, output: Blocks): Promise<void> {
  await appendWordPart(archive, output, 'word/footnotes.xml', 'footnotes', 'footnote', 'footnote');
  await appendWordPart(archive, output, 'word/endnotes.xml', 'endnotes', 'endnote', 'endnote');
  await appendWordPart(archive, output, 'word/comments.xml', 'comments', 'comment', 'comment');
  const relsPath = 'word/_rels/document.xml.rels';
  if (!archive.has(relsPath)) { return; }
  try {
    const rels = await archive.part(relsPath, 'Relationships');
    for (const rel of children(rels, 'Relationship')) {
      const type = attribute(rel, 'Type');
      const kind = type.endsWith('/header') ? 'header' : type.endsWith('/footer') ? 'footer' : '';
      const mode = attribute(rel, 'TargetMode');
      if (!kind || (mode.length > 0 && mode !== 'Internal')) { continue; }
      const target = attribute(rel, 'Target');
      if (!/^[A-Za-z0-9._-]+\.xml$/i.test(target)) { continue; }
      await appendWordPart(archive, output, 'word/' + target, kind === 'header' ? 'hdr' : 'ftr', 'p', kind);
    }
  } catch (err) {
    if (err instanceof Error && err.message === 'limit') { throw err; }
  }
}

// Use only saved OOXML caches. Never follow workbook links or evaluate formulas.
function chartPoints(container?: Object): Map<number, string> {
  const points = new Map<number, string>();
  for (const type of ['str', 'num']) {
    const ref = children(container, type + 'Ref')[0];
    const cache = children(ref, type + 'Cache')[0] || children(container, type + 'Lit')[0];
    for (const point of children(cache, 'pt')) {
      const key = attribute(point, 'idx');
      if (!/^\d{1,8}$/.test(key)) { continue; }
      const value = valueOfNode(children(point, 'v')[0]).trim();
      if (value.length > 256 || points.size >= 128) { throw new Error('chart'); }
      if (value) { points.set(Number(key), value); }
    }
  }
  return points;
}

function chartLabel(tx?: Object): string {
  const rich = children(tx, 'rich')[0];
  const label = children(rich, 'p').map((p: Object): string => textRuns(p, 0)).join(' ').trim();
  return (label || valueOfNode(children(tx, 'v')[0]) || chartPoints(tx).get(0) || '').slice(0, 256);
}

function chartFormat(container?: Object): string {
  const cache = children(children(container, 'numRef')[0], 'numCache')[0] || children(container, 'numLit')[0];
  return valueOfNode(children(cache, 'formatCode')[0]).trim();
}

interface ChartEntry {
  row: number;
  plot: number;
  key: number;
  value: number;
  stacked: boolean;
  percent: boolean;
  rawStart: number;
  rawEnd: number;
}

function chartBlock(root: Object, number: number): OfficeBlock | undefined {
  const chart = children(root, 'chart')[0];
  const epoch = children(root, 'date1904')[0];
  const use1904 = !!epoch && !['0', 'false'].includes(attribute(epoch, 'val'));
  const title = chartLabel(children(children(chart, 'title')[0], 'tx')[0]);
  const area = children(chart, 'plotArea')[0];
  if (!area) { return undefined; }
  const bars: ChartBar[] = [];
  const rows: string[] = [];
  const entries: ChartEntry[] = [];
  let series = 0;
  let plotIndex = 0;
  for (const plot of descendants(area, 0)) {
    const grouping = attribute(children(plot, 'grouping')[0], 'val');
    const stacked = grouping === 'stacked' || grouping === 'percentStacked';
    const percent = grouping === 'percentStacked';
    for (const item of children(plot, 'ser')) {
      const name = chartLabel(children(item, 'tx')[0]);
      const categorySource = children(item, 'cat')[0] || children(item, 'xVal')[0];
      const valueSource = children(item, 'val')[0] || children(item, 'yVal')[0];
      const cats = chartPoints(categorySource);
      const data = chartPoints(valueSource);
      const categoryFormat = chartFormat(categorySource);
      const valueFormat = chartFormat(valueSource);
      const keys: number[] = [];
      data.forEach((_v: string, key: number) => { keys.push(key); });
      keys.sort((a: number, b: number): number => a - b);
      for (const key of keys) {
        const raw = (data.get(key) ?? '').trim();
        // 缺失值、空白和错误缓存都不是 0，跳过该数据点而不是画成零值横条。
        if (!raw) { continue; }
        const value = Number(raw);
        if (!Number.isFinite(value)) { continue; }
        if (rows.length >= 128) { return undefined; }
        const label = cats.get(key);
        const category = label ? workbookDisplay(label, categoryFormat, use1904) : String(key + 1);
        const display = workbookDisplay(raw, valueFormat, use1904);
        rows.push((name ? name + ' · ' : '') + category + '    ' + display);
        bars.push({ start: 0, width: 0, series: series });
        entries.push({ row: rows.length - 1, plot: plotIndex, key: key, value: value, stacked: stacked,
          percent: percent, rawStart: 0, rawEnd: 0 });
      }
      series++;
    }
    plotIndex++;
  }
  if (!rows.length) { return undefined; }
  // 簇状/折线/饼图沿用统一零基准坐标；同一图表内的堆叠与百分比堆叠按类别累计。
  let low = 0;
  let high = 0;
  let stackedLow = 0;
  let stackedHigh = 0;
  const stacks: Map<string, ChartEntry[]> = new Map<string, ChartEntry[]>();
  for (const entry of entries) {
    if (!entry.stacked) {
      low = Math.min(low, entry.value);
      high = Math.max(high, entry.value);
      continue;
    }
    const groupKey = String(entry.plot) + ':' + String(entry.key);
    const list = stacks.get(groupKey) ?? [];
    list.push(entry);
    stacks.set(groupKey, list);
  }
  if (!Number.isFinite(high - low) || !Number.isFinite(stackedHigh - stackedLow)) { return undefined; }
  const range = high - low || 1;
  stacks.forEach((list: ChartEntry[]) => {
    if (list.length && list[0].percent) {
      let total = 0;
      for (const entry of list) { total += Math.abs(entry.value); }
      let cursor = 0;
      for (const entry of list) {
        const width = total > 0 ? Math.abs(entry.value) / total * 100 : 0;
        entry.rawStart = cursor;
        entry.rawEnd = cursor + width;
        cursor += width;
      }
      return;
    }
    let positive = 0;
    let negative = 0;
    for (const entry of list) {
      if (entry.value >= 0) {
        entry.rawStart = positive;
        positive += entry.value;
        entry.rawEnd = positive;
      } else {
        entry.rawStart = negative + entry.value;
        negative += entry.value;
        entry.rawEnd = negative;
      }
      stackedLow = Math.min(stackedLow, entry.rawStart);
      stackedHigh = Math.max(stackedHigh, entry.rawEnd);
    }
  });
  const stackedRange = stackedHigh - stackedLow || 1;
  for (const entry of entries) {
    if (!entry.stacked) {
      bars[entry.row].start = (Math.min(entry.value, 0) - low) / range * 100;
      bars[entry.row].width = Math.abs(entry.value) / range * 100;
    } else if (entry.percent) {
      bars[entry.row].start = entry.rawStart;
      bars[entry.row].width = entry.rawEnd - entry.rawStart;
    } else {
      bars[entry.row].start = (entry.rawStart - stackedLow) / stackedRange * 100;
      bars[entry.row].width = Math.abs(entry.value) / stackedRange * 100;
    }
  }
  return { kind: 'chart', number: number, title: title, columns: rows, text: rows.join('\n'), bars: bars };
}

interface PictureGroup {
  block: OfficeBlock;
  ids: string[];
  part: string;
}

// Resolve only explicit embeds once all text has been parsed. Optional media must
// never consume the archive budget needed by later slides or text extraction.
class Blocks {
  private groups: PictureGroup[] = [];
  private attempts: number = 0;

  attach(ids: string[], part: string): void {
    if (!ids.length || this.groups.length >= 128) { return; }
    this.groups.push({ block: this.values[this.values.length - 1], ids: ids, part: part });
  }

  private addNotice(block: OfficeBlock, code: string): void {
    const list: string[] = block.notices ?? [];
    if (!list.includes(code)) {
      list.push(code);
      block.notices = list;
    }
  }

  private async relationships(archive: OfficeArchive, part: string): Promise<Map<string, string>> {
    const targets = new Map<string, string>();
    const split = part.lastIndexOf('/') + 1;
    const path = part.slice(0, split) + '_rels/' + part.slice(split) + '.rels';
    if (!archive.has(path)) { return targets; }
    const rels = await archive.part(path, 'Relationships');
    for (const rel of children(rels, 'Relationship')) {
      const mode = attribute(rel, 'TargetMode');
      const external = !!(mode && mode !== 'Internal');
      const target = attribute(rel, 'Target');
      const word = part.startsWith('word/');
      const root = word ? 'word/' : 'ppt/';
      if (attribute(rel, 'Type').endsWith('/chart')) {
        if (external) { continue; }
        const link = attribute(rel, 'Id');
        const local = word ? 'charts/' : '../charts/';
        const file = target.startsWith('/' + root + 'charts/') ? target.slice(root.length + 8) :
          (target.startsWith(local) ? target.slice(local.length) : '');
        if (link && /^[a-zA-Z0-9_-]+\.xml$/i.test(file)) {
          targets.set('#chart:' + link, root + 'charts/' + file);
        }
        continue;
      }
      if (!attribute(rel, 'Type').endsWith('/image')) { continue; }
      const id = attribute(rel, 'Id');
      if (!id) { continue; }
      if (external) {
        // 外链图片只记录降级标记，绝不读取或联网。
        targets.set(id, '#external');
        continue;
      }
      const relative = word ? 'media/' : '../media/';
      const prefix = '/' + root + 'media/';
      const name = target.startsWith(prefix) ? target.slice(prefix.length) :
        (target.startsWith(relative) ? target.slice(relative.length) : '');
      if (/^[^\\/:?%#\x00-\x1f]+\.(png|jpe?g|emf|wmf|emz|wmz|svg|gif|bmp|tiff?|webp)$/i.test(name)) {
        targets.set(id, root + 'media/' + name);
      }
    }
    return targets;
  }

  async resolve(archive: OfficeArchive, includePictures: boolean): Promise<void> {
    const charts = new Map<OfficeBlock, OfficeBlock[]>();
    let chartCount = 0;
    let previous = '';
    let paths = new Map<string, string>();
    let remaining = 6291456;
    const cache = new Map<string, OfficePicture>();
    for (const group of this.groups) {
      if (taskpool.Task.isCanceled()) { throw new Error('limit'); }
      if (!includePictures && !group.ids.some((id: string) => id.startsWith('#chart:'))) { continue; }
      if (group.part !== previous) {
        previous = group.part;
        try { paths = await this.relationships(archive, group.part); }
        catch (_err) { paths = new Map<string, string>(); }
      }
      const pictures: OfficePicture[] = [];
      for (const id of group.ids) {
        const path = paths.get(id);
        if (!path || (path !== '#external' && !archive.has(path))) { continue; }
        if (taskpool.Task.isCanceled()) { throw new Error('limit'); }
        if (path === '#external') {
          if (includePictures) { this.addNotice(group.block, 'picture-external'); }
          continue;
        }
        if (id.startsWith('#chart:') && path.endsWith('.xml')) {
          if (++chartCount > 32) { continue; }
          try {
            const block = chartBlock(await archive.part(path, 'chartSpace'), group.block.number);
            if (block && this.count + block.title.length + block.text.length <= 2097152) {
              this.count += block.title.length + block.text.length;
              const list: OfficeBlock[] = charts.get(group.block) ?? [];
              list.push(block);
              charts.set(group.block, list);
            }
          } catch (_err) { /* Ignore unusable caches, preserve the surrounding document. */ }
          continue;
        }
        if (!includePictures) { continue; }
        const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
        if (extension !== 'png' && extension !== 'jpg' && extension !== 'jpeg') {
          const vector = ['emf', 'wmf', 'emz', 'wmz', 'svg'].includes(extension);
          this.addNotice(group.block, vector ? 'picture-vector' : 'picture-format');
          continue;
        }
        if (remaining <= 0 || ++this.attempts > 64) {
          this.addNotice(group.block, 'picture-limit');
          continue;
        }
        try {
          let picture = cache.get(path);
          if (!picture) {
            const bytes = await archive.picture(path);
            if (!bytes || bytes.length > remaining) {
              this.addNotice(group.block, bytes ? 'picture-limit' : 'picture-size');
              continue;
            }
            const png = extension === 'png';
            const ratio = embeddedImageRatio(bytes, png);
            if (!ratio) {
              this.addNotice(group.block, 'picture-size');
              continue;
            }
            const data = new util.Base64Helper().encodeToStringSync(bytes);
            picture = { source: (png ? 'data:image/png;base64,' : 'data:image/jpeg;base64,') + data, ratio: ratio };
            cache.set(path, picture);
          }
          const size = picture.source.length;
          if (size > remaining) {
            this.addNotice(group.block, 'picture-limit');
            continue;
          }
          remaining -= size;
          pictures.push(picture);
        } catch (_err) { /* A broken picture must not hide adjacent text. */ }
      }
      if (pictures.length) { group.block.pictures = pictures; }
    }
    if (charts.size) {
      const merged: OfficeBlock[] = [];
      for (const original of this.values) {
        const extra = charts.get(original);
        if (!extra || original.title || original.text || original.pictures) { merged.push(original); }
        if (extra) { merged.push(...extra); }
      }
      this.values = merged;
    }
  }

  values: OfficeBlock[] = [];
  private count: number = 0;

  add(kind: string, title: string, text: string, number: number = 0, columns?: string[]): void {
    this.count += title.length + text.length;
    if (this.values.length >= 10000 || this.count > 2097152 || taskpool.Task.isCanceled()) {
      throw new Error('limit');
    }
    this.values.push({ kind: kind, title: title, text: text, number: number, columns: columns });
  }
}

function readWordBody(node: Object, headings: Set<string>, output: Blocks, depth: number): void {
  for (const block of descendants(node, depth)) {
    const tag = localName(block);
    if (tag === 'p') {
      const tokens: FlowToken[] = [];
      flowTokens(block, 0, tokens);
      const hasText = tokens.some((token: FlowToken): boolean => token.text.trim().length > 0);
      const hasIds = tokens.some((token: FlowToken): boolean => token.ids.length > 0);
      if (!hasText && !hasIds) { continue; }
      const props = children(block, 'pPr')[0];
      const style = children(props, 'pStyle')[0];
      const outline = children(props, 'outlineLvl')[0];
      const id = style ? wordAttribute(style, 'val') : '';
      let heading = headings.has(id) || /^(heading[1-9]|title|subtitle)$/i.test(id) ||
        !!(outline && wordAttribute(outline, 'val') && Number(wordAttribute(outline, 'val')) < 9);
      for (const token of tokens) {
        if (token.ids.length > 0) {
          output.add('paragraph', '', '');
          output.attach(token.ids, 'word/document.xml');
          continue;
        }
        const text = token.text.trim();
        if (!text) { continue; }
        if (heading) {
          output.add('heading', text, '');
          heading = false;
        } else {
          output.add('paragraph', '', text);
        }
      }
    } else if (tag === 'tbl') {
      for (const row of children(block, 'tr')) {
        const ids: string[] = [];
        const columns = tableColumns(row, ids);
        const line = columns.join('\t');
        if (line.trim() || ids.length) {
          output.add('row', '', line.trim() ? line : '', 0, line.trim() && columns.length <= 4 ? columns : undefined);
          output.attach(ids, 'word/document.xml');
        }
      }
    } else if (tag === 'sdt' || tag === 'sdtContent' || tag === 'ins' || tag === 'customXml') {
      readWordBody(block, headings, output, depth + 1);
    }
  }
}

async function word(archive: OfficeArchive, output: Blocks): Promise<void> {
  const document = await archive.part('word/document.xml', 'document');
  const body = children(document, 'body')[0];
  if (!body) { throw new Error('xml'); }
  const headings = new Set<string>();
  if (archive.has('word/styles.xml')) {
    const styles = await archive.part('word/styles.xml', 'styles');
    for (const style of children(styles, 'style')) {
      const name = children(style, 'name')[0];
      const id = wordAttribute(style, 'styleId');
      if (name && id && /^(heading\s*[1-9]|title|subtitle|标题\s*[1-9]?)$/i.test(wordAttribute(name, 'val'))) {
        headings.add(id);
      }
    }
  }
  readWordBody(body, headings, output, 0);
  await wordExtras(archive, output);
}

class Slide {
  ids: string[] = [];
  title: string = '';
  lines: string[] = [];

  shapes(group: Object, depth: number): void {
    for (const shape of descendants(group, depth)) {
      const kind = localName(shape);
      if (kind === 'grpSp') {
        this.shapes(shape, depth + 1);
      } else if (kind === 'pic') {
        const props = children(children(shape, 'nvPicPr')[0], 'cNvPr')[0];
        if (props && ['1', 'true'].includes(attribute(props, 'hidden'))) { continue; }
        collectDrawing(shape, this.ids, 0);
      } else if (kind === 'sp') {
        const nv = children(shape, 'nvSpPr')[0];
        const settings = children(nv, 'cNvPr')[0];
        if (settings && ['1','true'].includes(attribute(settings, 'hidden'))) { continue; }
        const ph = children(children(nv, 'nvPr')[0], 'ph')[0];
        const role = ph ? attribute(ph, 'type') : '';
        if (['sldNum', 'dt', 'ftr', 'hdr'].includes(role)) { continue; }
        for (const p of children(children(shape, 'txBody')[0], 'p')) {
          const text = flowText(p).trim();
          if (!text) { continue; }
          if ((role === 'title' || role === 'ctrTitle') && !this.title) { this.title = text; }
          else { this.lines.push(text); }
        }
      } else if (kind === 'graphicFrame') {
        const payload = children(children(shape, 'graphic')[0], 'graphicData')[0];
        const settings = children(children(shape, 'nvGraphicFramePr')[0], 'cNvPr')[0];
        if (settings && ['1','true'].includes(attribute(settings, 'hidden'))) { continue; }
        for (const chart of children(payload, 'chart')) { collectDrawing(chart, this.ids, 0); }
        for (const row of children(children(payload, 'tbl')[0], 'tr')) {
          const text = tableColumns(row).join('\t');
          if (text.trim()) { this.lines.push(text); }
        }
      }
    }
  }
}

async function presentation(archive: OfficeArchive, output: Blocks): Promise<void> {
  const deck = await archive.part('ppt/presentation.xml', 'presentation');
  const rels = await archive.part('ppt/_rels/presentation.xml.rels', 'Relationships');
  const targets = new Map<string, string>();
  for (const rel of children(rels, 'Relationship')) {
    if (!attribute(rel, 'Type').endsWith('/slide') || attribute(rel, 'TargetMode') === 'External') { continue; }
    const id = attribute(rel, 'Id');
    const target = attribute(rel, 'Target');
    const path = target.startsWith('/ppt/') ? target.slice(1) : 'ppt/' + target;
    if (!/^ppt\/slides\/[A-Za-z0-9._-]+\.xml$/i.test(path) || !id || targets.has(id)) { throw new Error('xml'); }
    targets.set(id, path);
  }
  const order = children(children(deck, 'sldIdLst')[0], 'sldId');
  if (order.length > 512) { throw new Error('limit'); }
  const used = new Set<string>();
  for (let i = 0; i < order.length; i++) {
    const id = attribute(order[i], 'r:id') || attribute(order[i], 'id');
    const path = targets.get(id);
    if (!path || used.has(path)) { throw new Error('xml'); }
    used.add(path);
    const source = await archive.part(path, 'sld');
    if (['0','false'].includes(attribute(source, 'show'))) { continue; }
    const tree = children(children(source, 'cSld')[0], 'spTree')[0];
    if (!tree) { throw new Error('xml'); }
    const slide = new Slide();
    slide.shapes(tree, 0);
    output.add('slide', slide.title, slide.lines.join('\n'), i + 1);
    output.attach(slide.ids, path);
  }
}

export async function officeBlocks(bytes: Uint8Array, slides: boolean, pictures: boolean = true): Promise<OfficeBlock[] | string> {
  try {
    const archive = new OfficeArchive(bytes);
    const result = new Blocks();
    if (slides) { await presentation(archive, result); }
    else { await word(archive, result); }
    await result.resolve(archive, pictures);
    return result.values.length ? result.values : 'empty';
  } catch (err) {
    return err instanceof Error && err.message === 'limit' ? 'limit' : 'failed';
  }
}

export function blockText(block: OfficeBlock): string {
  return block.title && block.text ? block.title + '\n' + block.text : block.title || block.text;
}

export function selectedOfficeText(blocks: OfficeBlock[], selected: number[]): string {
  let output = '';
  let previous = '';
  for (const id of selected.slice().sort((a: number, b: number): number => a - b)) {
    const block = blocks[id];
    if (!block || !blockText(block)) { return ''; }
    if (output) { output += previous === 'row' && block.kind === 'row' ? '\n' : '\n\n'; }
    output += blockText(block);
    if (output.length > 32000) { return ''; }
    previous = block.kind;
  }
  return output;
}

export interface OfficeOcrItem {
  block: number;
  source: string;
}

// 按段落/幻灯片与图片出现顺序列出待识别图片；selected 为空表示整份文档。
export function officeOcrItems(blocks: OfficeBlock[], selected: number[]): OfficeOcrItem[] {
  const items: OfficeOcrItem[] = [];
  const chosen: Set<number> = new Set<number>(selected);
  for (let i = 0; i < blocks.length; i++) {
    if (selected.length > 0 && !chosen.has(i)) { continue; }
    const pictures = blocks[i].pictures;
    if (!pictures) { continue; }
    for (const picture of pictures) {
      items.push({ block: i, source: picture.source });
    }
  }
  return items;
}

// 将逐张识别结果按块顺序合入正文；识别行与正文/其他图片中已出现的文本行去重。
// ocr 与 officeOcrItems 的结果一一对应，null 表示该图片识别失败。
export function officeOcrDraft(blocks: OfficeBlock[], selected: number[], ocr: Array<string | null>): string {
  const chosen: Set<number> = new Set<number>(selected);
  const seen: Set<string> = new Set<string>();
  let output = '';
  let previous = '';
  let cursor = 0;
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const pictures = block.pictures ?? [];
    if (selected.length > 0 && !chosen.has(i)) { cursor += pictures.length; continue; }
    const parts: string[] = [];
    const base = blockText(block);
    if (base) {
      for (const raw of base.split(/\r?\n/)) {
        const key = raw.replace(/\s+/g, ' ').trim();
        if (key) { seen.add(key); }
      }
      parts.push(base);
    }
    const ocrLines: string[] = [];
    for (let p = 0; p < pictures.length; p++) {
      const text = cursor < ocr.length ? ocr[cursor] : null;
      cursor++;
      if (typeof text !== 'string') { continue; }
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) { continue; }
        const key = line.replace(/\s+/g, ' ');
        if (seen.has(key)) { continue; }
        seen.add(key);
        ocrLines.push(line);
      }
    }
    if (ocrLines.length > 0) { parts.push(ocrLines.join('\n')); }
    if (!parts.length) { continue; }
    if (output) { output += previous === 'row' && block.kind === 'row' ? '\n' : '\n\n'; }
    output += parts.join('\n');
    if (output.length > 32000) { return ''; }
    previous = block.kind;
  }
  return output;
}
