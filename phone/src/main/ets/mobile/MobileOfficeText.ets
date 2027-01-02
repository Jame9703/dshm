import { embeddedImageRatio } from './MobileHtmlImage';
import { taskpool, util } from '@kit.ArkTS';
import { getArray } from 'connection';
import { OfficeArchive, attribute, children, localName, valueOfNode } from './MobileOfficeArchive';

export interface OfficePicture {
  source: string;
  ratio: number;
}

export interface OfficeBlock {
  pictures?: OfficePicture[];
  kind: string;
  title: string;
  text: string;
  number: number;
  columns?: string[];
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

  private async images(archive: OfficeArchive, part: string): Promise<Map<string, string>> {
    const targets = new Map<string, string>();
    const split = part.lastIndexOf('/') + 1;
    const path = part.slice(0, split) + '_rels/' + part.slice(split) + '.rels';
    if (!archive.has(path)) { return targets; }
    const rels = await archive.part(path, 'Relationships');
    for (const rel of children(rels, 'Relationship')) {
      const mode = attribute(rel, 'TargetMode');
      if ((mode && mode !== 'Internal') || !attribute(rel, 'Type').endsWith('/image')) { continue; }
      const target = attribute(rel, 'Target');
      const word = part.startsWith('word/');
      const root = word ? 'word/' : 'ppt/';
      const relative = word ? 'media/' : '../media/';
      const prefix = '/' + root + 'media/';
      const name = target.startsWith(prefix) ? target.slice(prefix.length) :
        (target.startsWith(relative) ? target.slice(relative.length) : '');
      const id = attribute(rel, 'Id');
      if (id && /^[^\\/:?%#\x00-\x1f]+\.(png|jpe?g)$/i.test(name)) {
        targets.set(id, root + 'media/' + name);
      }
    }
    return targets;
  }

  async resolve(archive: OfficeArchive): Promise<void> {
    let previous = '';
    let paths = new Map<string, string>();
    let remaining = 6291456;
    const cache = new Map<string, OfficePicture>();
    for (const group of this.groups) {
      if (taskpool.Task.isCanceled() || this.attempts >= 64 || remaining <= 0) { break; }
      if (group.part !== previous) {
        previous = group.part;
        try { paths = await this.images(archive, group.part); }
        catch (_err) { paths = new Map<string, string>(); }
      }
      const pictures: OfficePicture[] = [];
      for (const id of group.ids) {
        const path = paths.get(id);
        if (!path || !archive.has(path)) { continue; }
        if (++this.attempts > 64 || taskpool.Task.isCanceled()) { break; }
        try {
          let picture = cache.get(path);
          if (!picture) {
            const bytes = await archive.picture(path);
            if (!bytes || bytes.length > remaining) { continue; }
            const png = /\.png$/i.test(path);
            const ratio = embeddedImageRatio(bytes, png);
            if (!ratio) { continue; }
            const data = new util.Base64Helper().encodeToStringSync(bytes);
            picture = { source: (png ? 'data:image/png;base64,' : 'data:image/jpeg;base64,') + data, ratio: ratio };
            cache.set(path, picture);
          }
          const size = picture.source.length;
          if (size > remaining) { continue; }
          remaining -= size;
          pictures.push(picture);
        } catch (_err) { /* A broken picture must not hide adjacent text. */ }
      }
      if (pictures.length) { group.block.pictures = pictures; }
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
      const ids: string[] = [];
      const text = textRuns(block, 0, ids).trim();
      if (!text && !ids.length) { continue; }
      const props = children(block, 'pPr')[0];
      const style = children(props, 'pStyle')[0];
      const outline = children(props, 'outlineLvl')[0];
      const id = style ? wordAttribute(style, 'val') : '';
      if (headings.has(id) || /^(heading[1-9]|title|subtitle)$/i.test(id) ||
        (outline && Number(wordAttribute(outline, 'val')) < 9)) {
        output.add('heading', text, '');
      } else {
        output.add('paragraph', '', text);
      }
      output.attach(ids, 'word/document.xml');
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
          const text = textRuns(p, 0).trim();
          if (!text) { continue; }
          if ((role === 'title' || role === 'ctrTitle') && !this.title) { this.title = text; }
          else { this.lines.push(text); }
        }
      } else if (kind === 'graphicFrame') {
        const payload = children(children(shape, 'graphic')[0], 'graphicData')[0];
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
    if (pictures) { await result.resolve(archive); }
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
