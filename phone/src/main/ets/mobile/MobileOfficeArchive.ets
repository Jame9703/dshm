import { zlib } from '@kit.BasicServicesKit';
import { util, taskpool } from '@kit.ArkTS';
import xml from '@ohos.convertxml';
import { getString, getArray, getRecord } from 'connection';

interface Part {
  start: number;
  compressed: number;
  size: number;
  method: number;
  crc: number;
}

// Read only the XML and media parts referenced by the document. Never extract archive paths
// to the filesystem or follow external relationships.
export class OfficeArchive {
  private parts: Map<string, Part> = new Map<string, Part>();
  private data: Uint8Array;
  private expanded: number = 0;

  constructor(data: Uint8Array) {
    this.data = data;
    if (data.length > 16777216) { throw new Error('limit'); }
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    let end = data.length - 22;
    const min = Math.max(0, end - 65535);
    for (; end >= min; end--) {
      if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === data.length) {
        break;
      }
    }
    if (end < min || view.getUint32(end + 4, true) !== 0) { throw new Error('archive'); }
    const count = view.getUint16(end + 10, true);
    let pos = view.getUint32(end + 16, true);
    const directory = pos;
    if (count > 4096 || count !== view.getUint16(end + 8, true) ||
      pos + view.getUint32(end + 12, true) !== end) { throw new Error('archive'); }
    for (let i = 0; i < count; i++) {
      if (pos + 46 > end || view.getUint32(pos, true) !== 0x02014b50) { throw new Error('archive'); }
      const length = view.getUint16(pos + 28, true);
      const next = pos + 46 + length + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
      if (!length || length > 2048 || next > end || view.getUint16(pos + 34, true) ||
        (view.getUint16(pos + 8, true) & 1)) { throw new Error('archive'); }
      const path = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(data.subarray(pos + 46, pos + 46 + length));
      if (path.startsWith('/') || /[\\:\x00-\x1f]/.test(path) || path.split('/').includes('..') ||
        this.parts.has(path.toLowerCase())) { throw new Error('archive'); }
      const local = view.getUint32(pos + 42, true);
      const method = view.getUint16(pos + 10, true);
      const compressed = view.getUint32(pos + 20, true);
      if (local + 30 + length > directory || view.getUint32(local, true) !== 0x04034b50 ||
        view.getUint16(local + 26, true) !== length || view.getUint16(local + 8, true) !== method ||
        (view.getUint16(local + 6, true) & 1)) { throw new Error('archive'); }
      for (let j = 0; j < length; j++) {
        if (data[local + 30 + j] !== data[pos + 46 + j]) { throw new Error('archive'); }
      }
      const start = local + 30 + length + view.getUint16(local + 28, true);
      if (start + compressed > directory) { throw new Error('archive'); }
      this.parts.set(path.toLowerCase(), { start: start, compressed: compressed, method: method,
        size: view.getUint32(pos + 24, true), crc: view.getUint32(pos + 16, true) });
      pos = next;
    }
    if (pos !== end) { throw new Error('archive'); }
  }

  private async inflate(input: ArrayBuffer, size: number): Promise<ArrayBuffer> {
    const zip = zlib.createZipSync();
    const out = new ArrayBuffer(size + 1);
    const stream: zlib.ZStream = { nextIn: input, availableIn: input.byteLength, totalIn: 0,
      nextOut: out, availableOut: out.byteLength, totalOut: 0 };
    if (await zip.inflateInit2(stream, -15) !== zlib.ReturnStatus.OK) { throw new Error('archive'); }
    try {
      stream.nextIn = input;
      stream.availableIn = input.byteLength;
      stream.nextOut = out;
      stream.availableOut = out.byteLength;
      const status = await zip.inflate(stream, zlib.CompressFlushMode.FINISH);
      // The system fills the output buffer but updates byte counts on Zip's stream,
      // not on the caller's input object.
      const totals = await zip.getZStream();
      if (status !== zlib.ReturnStatus.STREAM_END || totals.totalOut !== size || totals.totalIn !== input.byteLength) {
        throw new Error('archive');
      }
      return out.slice(0, size);
    } finally { await zip.inflateEnd(stream); }
  }

  has(path: string): boolean {
    return this.parts.has(path.toLowerCase());
  }

  hasPrefix(prefix: string): boolean {
    const lower = prefix.toLowerCase();
    for (const key of this.parts.keys()) {
      if (key.startsWith(lower)) { return true; }
    }
    return false;
  }

  private async unpack(path: string): Promise<ArrayBuffer> {
    const part = this.parts.get(path.toLowerCase());
    if (!part || !part.size || (part.method !== 0 && part.method !== 8)) { throw new Error('archive'); }
    this.expanded += part.size;
    if (part.size > 12 * 1024 * 1024 || this.expanded > 32 * 1024 * 1024 || taskpool.Task.isCanceled()) {
      throw new Error('limit');
    }
    const packed = new ArrayBuffer(part.compressed);
    new Uint8Array(packed).set(this.data.subarray(part.start, part.start + part.compressed));
    const raw = part.method === 0 ? packed : await this.inflate(packed, part.size);
    if (raw.byteLength !== part.size || (await zlib.createChecksumSync().crc32(0, raw) >>> 0) !== part.crc) {
      throw new Error('archive');
    }
    return raw;
  }

  async picture(path: string): Promise<Uint8Array | undefined> {
    const part = this.parts.get(path.toLowerCase());
    if (!part || part.size > 2097152 || part.compressed > 2200000) { return undefined; }
    return new Uint8Array(await this.unpack(path));
  }

  async part(path: string, tag: string): Promise<Object> {
    const raw = await this.unpack(path);
    const content = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(raw));
    if (/<!\s*(DOCTYPE|ENTITY)|\x00/i.test(content)) { throw new Error('xml'); }
    let nodes = 0;
    for (let i = 0; i < content.length; i++) {
      if (content.charAt(i) === '<' && ++nodes > 1100000) { throw new Error('limit'); }
    }
    const tree = new xml.ConvertXML().fastConvertToJSObject(content);
    const root = children(tree, tag)[0];
    if (!root) { throw new Error('xml'); }
    return root;
  }
}

export function localName(node: Object): string {
  const tag = getString(node, '_name') ?? '';
  return tag.slice(tag.indexOf(':') + 1);
}

export function children(node: Object | undefined, name: string): Object[] {
  const items = getArray(node, '_elements') ?? [];
  return items.filter((item: Object): boolean => localName(item) === name);
}

export function attribute(node: Object, name: string): string {
  return getString(getRecord(node, '_attributes'), name) ?? '';
}

export function valueOfNode(node?: Object): string {
  let value = '';
  for (const child of getArray(node, '_elements') ?? []) {
    value += getString(child, '_text') ?? getString(child, '_cdata') ?? '';
  }
  return value;
}
