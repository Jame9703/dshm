#!/usr/bin/env node
/** 手机自定义背景存储门禁：ArkTS 子集、选图重编码、归属校验、旧图保留与取消清理（纯内存桩，不写真实文件）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const SOURCE_PATH = 'phone/src/main/ets/mobile/MobileWallpaperStore.ets';
const FILES_DIR = '/data/app/files';
const WALL_DIR = FILES_DIR + '/wallpaper';
const STORE_NAME = 'dshm_mobile_wallpaper';
const MAX_INPUT = 32 * 1024 * 1024;
const MAX_OUTPUT = 6 * 1024 * 1024;
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const U4 = '44444444-4444-4444-8444-444444444444';
const U5 = '55555555-5555-4555-8555-555555555555';
const U6 = '66666666-6666-4666-8666-666666666666';
const U7 = '77777777-7777-4777-8777-777777777777';
const source = readFileSync(new URL('../' + SOURCE_PATH, import.meta.url), 'utf8');

function staticProblems(code) {
  const problems = [];
  if (!/export interface WallpaperChoice \{\s*kind: string;\s*path: string;\s*blur: number;\s*glass: number;\s*\}/.test(code)) {
    problems.push('缺少约定的 WallpaperChoice 字段');
  }
  for (const sig of [
    'export class MobileWallpaperStore {',
    'async load(context: common.Context): Promise<WallpaperChoice>',
    'async pick(context: common.Context, fromFiles: boolean = false): Promise<string>',
    'async save(context: common.Context, choice: WallpaperChoice): Promise<boolean>',
    'async discard(context: common.Context, path: string): Promise<void>',
  ]) {
    if (!code.includes(sig)) problems.push('缺少约定签名：' + sig);
  }
  for (const kind of ['off', 'warm', 'ocean', 'dusk', 'photo']) {
    if (!code.includes("'" + kind + "'")) problems.push('缺少类型取值：' + kind);
  }
  const noComments = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  if (/\b(?:any|unknown)\b/.test(noComments)) problems.push('ArkTS 禁止 any/unknown');
  const body = noComments.replace(/^import .*$/gm, '');
  if (/\bas\s+[A-Za-z_$<>{}[\]().]/.test(body)) problems.push('ArkTS 禁止 as 断言');
  if (/\[\s*['"`]/.test(noComments)) problems.push('ArkTS 禁止动态属性访问');
  const imports = [...code.matchAll(/^import .*$/gm)].map((m) => m[0]);
  if (JSON.stringify(imports) !== JSON.stringify([
    "import type { common } from '@kit.AbilityKit';",
    "import { preferences } from '@kit.ArkData';",
    "import { fileIo as fs, picker } from '@kit.CoreFileKit';",
    "import { photoAccessHelper } from '@kit.MediaLibraryKit';",
    "import { image } from '@kit.ImageKit';",
    "import type { BusinessError } from '@kit.BasicServicesKit';",
    "import { util } from '@kit.ArkTS';",
  ])) problems.push('导入面偏离白名单');
  for (const bad of ['hilog', 'console.', 'fetch(', 'http://', 'https://', 'requestPermissions', 'abilityAccessCtrl',
    'WebSocket', 'XMLHttpRequest', 'distributed', 'cloud', 'pasteboard', 'fileUri', 'getUriFromPath', 'copyFile',
    'documentViewPicker', 'persistPermission', 'FileAccess', 'module.json5']) {
    if (noComments.includes(bad)) problems.push('禁止日志/联网/权限/URI 或直接复制：' + bad);
  }
  for (const need of ['new photoAccessHelper.PhotoViewPicker()', 'maxSelectNumber: 1',
    'photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE', "'image/jpeg'", 'packToData', 'createPixelMap',
    'desiredSize', 'preferences.getPreferences', 'flush()', 'filesDir', 'lstatSync', 'isSymbolicLink', 'listFileSync']) {
    if (!noComments.includes(need)) problems.push('缺少关键实现：' + need);
  }
  return problems;
}

function compile(source) {
  const code = source.replace(/^import .*;$/gm, '').replaceAll('export ', '');
  return stripTypeScriptTypes(code) + '\n({ MobileWallpaperStore })';
}

function decode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

class FakeFs {
  constructor() {
    this.nodes = new Map();
    this.fds = new Map();
    this.nextFd = 20;
    this.nextIno = 100;
    this.ops = [];
    this.deleted = [];
    this.fail = new Set();
    this.shortWrite = false;
    this.OpenMode = { READ_ONLY: 0, WRITE_ONLY: 1, READ_WRITE: 2, CREATE: 0o100, TRUNC: 0o1000, NOFOLLOW: 0o400000 };
  }
  node(path) {
    return this.nodes.get(path);
  }
  putDir(path) {
    let cur = '';
    for (const part of path.split('/')) {
      if (!part) continue;
      cur += '/' + part;
      if (!this.nodes.has(cur)) this.nodes.set(cur, { kind: 'dir', ino: this.nextIno++ });
    }
  }
  putFile(path, bytes, meta = {}) {
    const parent = path.substring(0, path.lastIndexOf('/'));
    if (parent) this.putDir(parent);
    const data = typeof bytes === 'string' ? Uint8Array.from(Buffer.from(bytes)) : Uint8Array.from(bytes);
    const node = { kind: 'file', data, size: meta.reportedSize ?? data.byteLength, ino: this.nextIno++, meta: meta.image };
    this.nodes.set(path, node);
    return node;
  }
  putSymlink(path, target) {
    const parent = path.substring(0, path.lastIndexOf('/'));
    if (parent) this.putDir(parent);
    this.nodes.set(path, { kind: 'symlink', target, ino: this.nextIno++, size: 0 });
  }
  statOf(node) {
    return {
      ino: node.ino, dev: 1, size: node.kind === 'file' ? node.size : 0,
      isFile: () => node.kind === 'file',
      isDirectory: () => node.kind === 'dir',
      isSymbolicLink: () => node.kind === 'symlink'
    };
  }
  accessSync(path) {
    return this.nodes.has(path);
  }
  mkdirSync(path, recursion = false) {
    if (this.fail.has('mkdir')) throw new Error('mkdir-fail');
    if (this.nodes.has(path)) throw new Error('EEXIST');
    const parent = path.substring(0, path.lastIndexOf('/'));
    if (!this.nodes.has(parent)) {
      if (!recursion) throw new Error('ENOENT');
      this.putDir(parent);
    }
    this.nodes.set(path, { kind: 'dir', ino: this.nextIno++ });
    this.ops.push('mkdir:' + path);
  }
  lstatSync(path) {
    if (this.fail.has('lstat')) throw new Error('lstat-fail');
    const node = this.nodes.get(path);
    if (!node) throw new Error('ENOENT:' + path);
    return this.statOf(node);
  }
  statSync(pathOrFd) {
    if (typeof pathOrFd === 'number') {
      const f = this.fds.get(pathOrFd);
      if (!f) throw new Error('EBADF');
      return this.statOf(f.node);
    }
    const node = this.nodes.get(pathOrFd);
    if (!node) throw new Error('ENOENT');
    return this.statOf(node);
  }
  openSync(path, mode = 0) {
    if (this.fail.has('open')) throw new Error('open-fail');
    let node = this.nodes.get(path);
    const creating = (mode & this.OpenMode.CREATE) !== 0;
    const write = (mode & 3) !== 0;
    if (creating) {
      const parent = path.substring(0, path.lastIndexOf('/'));
      if (!this.nodes.has(parent)) throw new Error('ENOENT');
      if (node) {
        if ((mode & 0o200) !== 0) throw new Error('EEXIST');
        if (write && (mode & this.OpenMode.TRUNC) !== 0 && node.kind === 'file') {
          node.data = new Uint8Array(0);
          node.size = 0;
        }
      } else {
        node = { kind: 'file', data: new Uint8Array(0), size: 0, ino: this.nextIno++, meta: undefined };
        this.nodes.set(path, node);
      }
    }
    if (!node) throw new Error('ENOENT:' + path);
    if ((mode & this.OpenMode.NOFOLLOW) !== 0 && node.kind === 'symlink') throw new Error('ELOOP');
    if (node.kind !== 'file') throw new Error('EISDIR');
    const fd = this.nextFd++;
    this.fds.set(fd, { fd, path, node });
    this.ops.push('open:' + path);
    return { fd };
  }
  writeSync(fd, buffer) {
    if (this.fail.has('write')) throw new Error('write-fail');
    const f = this.fds.get(fd);
    if (!f) throw new Error('EBADF');
    const view = new Uint8Array(buffer);
    const n = this.shortWrite ? Math.max(0, view.byteLength - 1) : view.byteLength;
    f.node.data = Uint8Array.from(view.subarray(0, n));
    f.node.size = n;
    this.ops.push('write:' + f.path + ':' + n);
    return n;
  }
  fsyncSync(fd) {
    if (this.fail.has('fsync')) throw new Error('fsync-fail');
    if (!this.fds.has(fd)) throw new Error('EBADF');
    this.ops.push('fsync');
  }
  closeSync(fdOrFile) {
    const fd = typeof fdOrFile === 'number' ? fdOrFile : fdOrFile.fd;
    if (!this.fds.has(fd)) throw new Error('EBADF');
    this.fds.delete(fd);
    this.ops.push('close:' + fd);
  }
  renameSync(oldPath, newPath) {
    if (this.fail.has('rename')) throw new Error('rename-fail');
    const node = this.nodes.get(oldPath);
    if (!node) throw new Error('ENOENT');
    const parent = newPath.substring(0, newPath.lastIndexOf('/'));
    if (!this.nodes.has(parent)) throw new Error('ENOENT');
    if (this.nodes.has(newPath)) throw new Error('EEXIST');
    this.nodes.delete(oldPath);
    this.nodes.set(newPath, node);
    this.ops.push('rename:' + oldPath + '->' + newPath);
  }
  unlinkSync(path) {
    if (this.fail.has('unlink')) throw new Error('unlink-fail');
    const node = this.nodes.get(path);
    if (!node) throw new Error('ENOENT');
    if (node.kind === 'dir') throw new Error('EISDIR');
    this.nodes.delete(path);
    this.deleted.push(path);
    this.ops.push('unlink:' + path);
  }
  listFileSync(dir) {
    if (this.fail.has('list')) throw new Error('list-fail');
    const node = this.nodes.get(dir);
    if (!node || node.kind !== 'dir') throw new Error('ENOTDIR');
    const prefix = dir + '/';
    const names = [];
    for (const key of this.nodes.keys()) {
      if (key.startsWith(prefix)) {
        const rest = key.substring(prefix.length);
        if (rest.length > 0 && !rest.includes('/')) names.push(rest);
      }
    }
    return names;
  }
  metaForFd(fd) {
    const f = this.fds.get(fd);
    return f && f.node ? f.node.meta : undefined;
  }
  filesIn(dir) {
    const prefix = dir + '/';
    return [...this.nodes.keys()]
      .filter((k) => k.startsWith(prefix) && !k.substring(prefix.length).includes('/') && this.nodes.get(k).kind === 'file')
      .sort();
  }
}

class FakePreferences {
  constructor() {
    this.stores = new Map();
    this.ops = [];
    this.failGet = false;
    this.failGetKey = '';
    this.failFlush = false;
    this.failPutKey = '';
  }
  ensure(name) {
    if (!this.stores.has(name)) this.stores.set(name, { committed: new Map(), pending: new Map() });
    return this.stores.get(name);
  }
  seed(name, record) {
    const store = this.ensure(name);
    for (const [key, value] of Object.entries(record)) store.committed.set(key, value);
  }
  committed(name) {
    return Object.fromEntries(this.ensure(name).committed);
  }
  api() {
    const self = this;
    return {
      async getPreferences(context, nameOrOptions) {
        if (self.failGet) throw new Error('prefs-unavailable');
        assert.ok(context && typeof context.filesDir === 'string');
        const name = typeof nameOrOptions === 'string' ? nameOrOptions : nameOrOptions.name;
        assert.equal(name, STORE_NAME);
        const store = self.ensure(name);
        self.ops.push('getPreferences:' + name);
        return {
          async get(key, def) {
            if (self.failGetKey === key) throw new Error('get-fail');
            if (store.pending.has(key)) return store.pending.get(key);
            return store.committed.has(key) ? store.committed.get(key) : def;
          },
          async put(key, value) {
            if (self.failPutKey === key) throw new Error('put-fail');
            self.ops.push('put:' + key + '=' + String(value));
            store.pending.set(key, value);
          },
          async flush() {
            if (self.failFlush) throw new Error('flush-fail');
            for (const [key, value] of store.pending) store.committed.set(key, value);
            store.pending.clear();
            self.ops.push('flush');
          }
        };
      }
    };
  }
}

class FakePicker {
  constructor() {
    this.options = [];
    this.mode = 'ok';
    this.uris = [];
    this.code = 0;
    this.message = '';
  }
  api() {
    const self = this;
    return {
      PhotoViewMIMETypes: { IMAGE_TYPE: 'image/*', VIDEO_TYPE: 'video/*', IMAGE_VIDEO_TYPE: '*/*' },
      PhotoViewPicker: class {
        async select(options) {
          self.options.push(options);
          if (self.mode === 'throw') {
            const err = new Error(self.message || 'picker error');
            err.code = self.code;
            throw err;
          }
          if (self.mode === 'throw-plain') {
            throw { code: self.code, message: self.message };
          }
          return { photoUris: self.uris.slice(), isOriginalPhoto: false };
        }
      }
    };
  }
}

class FakeImage {
  constructor(fs) {
    this.fs = fs;
    this.sources = 0;
    this.decode = [];
    this.packs = [];
    this.released = { source: 0, pixel: 0, packer: 0 };
    this.failInfo = false;
    this.failDecode = false;
    this.failPack = false;
    this.emptyPack = false;
    this.hugePack = false;
  }
  api() {
    const self = this;
    return {
      PixelMapFormat: { RGBA_8888: 3 },
      createImageSource(fd) {
        const meta = self.fs.metaForFd(fd);
        if (!meta) throw new Error('not-an-image');
        self.sources++;
        return {
          async getImageInfo() {
            if (self.failInfo) throw new Error('info-fail');
            return { size: { width: meta.width, height: meta.height } };
          },
          async createPixelMap(options) {
            self.decode.push({
              width: options && options.desiredSize ? options.desiredSize.width : null,
              height: options && options.desiredSize ? options.desiredSize.height : null,
              format: options ? options.desiredPixelFormat : null
            });
            if (self.failDecode) throw new Error('decode-fail');
            const width = options && options.desiredSize ? options.desiredSize.width : meta.width;
            const height = options && options.desiredSize ? options.desiredSize.height : meta.height;
            return {
              async getImageInfo() {
                return { size: { width, height } };
              },
              async release() {
                self.released.pixel++;
              }
            };
          },
          async release() {
            self.released.source++;
          }
        };
      },
      createImagePacker() {
        return {
          async packToData(pixel, options) {
            self.packs.push({
              format: options ? options.format : '',
              quality: options ? options.quality : -1,
              bufferSize: options ? options.bufferSize : -1,
              needsPackProperties: options ? options.needsPackProperties : null
            });
            if (self.failPack) throw new Error('pack-fail');
            if (self.emptyPack) return new ArrayBuffer(0);
            if (self.hugePack) return new Uint8Array(MAX_OUTPUT + 2).buffer;
            const info = await pixel.getImageInfo();
            const text = 'JFIF-PACKED:' + info.size.width + 'x' + info.size.height + ':' + options.format + ':' + options.quality;
            const out = new Uint8Array(text.length);
            for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
            return out.buffer;
          },
          async release() {
            self.released.packer++;
          }
        };
      }
    };
  }
}

let uuidSeq = 0;

function create(source, options = {}) {
  uuidSeq = 0;
  const code = compile(source);
  const fs = new FakeFs();
  fs.putDir('/data/app');
  fs.putDir(FILES_DIR);
  if (options.wallDir !== false) fs.putDir(WALL_DIR);
  const prefs = new FakePreferences();
  const picker = new FakePicker();
  const image = new FakeImage(fs);
  const util = {
    generateRandomUUID() {
      uuidSeq++;
      return '00000000-0000-4000-8000-' + String(uuidSeq).padStart(12, '0');
    }
  };
  const sandbox = {
    fs,
    preferences: prefs.api(),
    photoAccessHelper: picker.api(),
    image: image.api(),
    util,
    ArrayBuffer,
    Uint8Array,
    Error,
    Number,
    Math,
    String
  };
  const { MobileWallpaperStore } = runInNewContext(code, sandbox);
  const store = new MobileWallpaperStore();
  const context = { filesDir: FILES_DIR };
  return { store, context, fs, prefs, picker, image };
}

async function testLoad(source) {
  const t = create(source);
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'off', path: '', blur: 65, glass: 62 });
  t.prefs.seed(STORE_NAME, { kind: 'neon', path: '/data/app/files/other/a.jpg', blur: 250, glass: -8 });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'off', path: '', blur: 100, glass: 0 });
  for (const kind of ['off', 'warm', 'ocean', 'dusk']) {
    t.prefs.seed(STORE_NAME, { kind, path: WALL_DIR + '/wp-' + U1 + '.jpg', blur: 12.5, glass: 100 });
    assert.deepEqual(plain(await t.store.load(t.context)), { kind, path: '', blur: 12.5, glass: 100 }, kind);
  }
  t.prefs.seed(STORE_NAME, { kind: 'ocean', blur: '40', glass: NaN });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'ocean', path: '', blur: 0, glass: 0 });
  const good = WALL_DIR + '/wp-' + U1 + '.jpg';
  t.fs.putFile(good, 'JPEGDATA');
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: good, blur: 30, glass: 70 });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'photo', path: good, blur: 30, glass: 70 });
  assert.deepEqual(plain(await t.store.load({ filesDir: FILES_DIR + '/' })),
    { kind: 'photo', path: good, blur: 30, glass: 70 });
  const rejected = [
    '/data/app/files/other/wp-' + U2 + '.jpg',
    '/etc/passwd',
    WALL_DIR + '/note.txt',
    WALL_DIR + '/wp-not-a-uuid.jpg',
    WALL_DIR + '/../wallpaper/wp-' + U1 + '.jpg',
    'file://' + good,
    WALL_DIR + '/wp-' + U3 + '.jpg',
    ''
  ];
  for (const path of rejected) {
    t.prefs.seed(STORE_NAME, { kind: 'photo', path, blur: 30, glass: 70 });
    assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'off', path: '', blur: 30, glass: 70 },
      'load 应拒绝 ' + path);
  }
  const link = WALL_DIR + '/wp-' + U4 + '.jpg';
  t.fs.putSymlink(link, good);
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: link, blur: 30, glass: 70 });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'off', path: '', blur: 30, glass: 70 }, '链接拒绝');
  const dirImage = WALL_DIR + '/wp-' + U5 + '.jpg';
  t.fs.putDir(dirImage);
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: dirImage, blur: 30, glass: 70 });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'off', path: '', blur: 30, glass: 70 }, '目录拒绝');
  const empty = WALL_DIR + '/wp-' + U6 + '.jpg';
  t.fs.putFile(empty, '');
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: empty, blur: 30, glass: 70 });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'off', path: '', blur: 30, glass: 70 }, '空文件拒绝');
  await assert.rejects(t.store.load({ filesDir: '' }));
  await assert.rejects(t.store.load({ filesDir: 'relative' }));
  await assert.rejects(t.store.load(null));
  t.prefs.failGet = true;
  await assert.rejects(t.store.load(t.context));
  t.prefs.failGet = false;
  t.prefs.failGetKey = 'path';
  await assert.rejects(t.store.load(t.context));
  t.prefs.failGetKey = '';
  // 壁纸子目录本身是链接时拒绝加载与保存
  const t2 = create(source, { wallDir: false });
  t2.fs.putDir('/data/app/files/real-wallpaper');
  t2.fs.putFile('/data/app/files/real-wallpaper/wp-' + U1 + '.jpg', 'JPEGDATA');
  t2.fs.putSymlink(WALL_DIR, '/data/app/files/real-wallpaper');
  t2.prefs.seed(STORE_NAME, { kind: 'photo', path: WALL_DIR + '/wp-' + U1 + '.jpg', blur: 0, glass: 0 });
  assert.deepEqual(plain(await t2.store.load(t2.context)), { kind: 'off', path: '', blur: 0, glass: 0 });
  assert.equal(await t2.store.save(t2.context,
    { kind: 'photo', path: WALL_DIR + '/wp-' + U1 + '.jpg', blur: 0, glass: 0 }), false);
  assert.ok(t2.fs.node('/data/app/files/real-wallpaper/wp-' + U1 + '.jpg'));
}

async function testPick(source) {
  const t = create(source);
  t.picker.mode = 'ok';
  t.picker.uris = [];
  assert.equal(await t.store.pick(t.context), '');
  assert.deepEqual(plain(t.picker.options), [{ MIMEType: 'image/*', maxSelectNumber: 1 }]);
  assert.equal(t.image.sources, 0);
  assert.deepEqual(t.fs.filesIn(WALL_DIR), []);
  t.picker.mode = 'throw';
  t.picker.code = 13900020;
  t.picker.message = 'cancel';
  assert.equal(await t.store.pick(t.context), '');
  t.picker.code = 0;
  t.picker.message = 'failed';
  assert.equal(await t.store.pick(t.context), '');
  t.picker.mode = 'throw-plain';
  t.picker.code = 500;
  t.picker.message = 'User cancelled';
  assert.equal(await t.store.pick(t.context), '');
  t.picker.mode = 'throw';
  t.picker.code = 500;
  t.picker.message = 'service error';
  await assert.rejects(t.store.pick(t.context));
  t.picker.mode = 'throw-plain';
  t.picker.code = 500;
  t.picker.message = 'boom';
  await assert.rejects(t.store.pick(t.context));

  const src = '/data/media/DCIM/photo1.jpg';
  t.fs.putFile(src, 'EXIF-SECRET-PAYLOAD' + 'x'.repeat(64), { image: { width: 4000, height: 3000 } });
  t.picker.mode = 'ok';
  t.picker.uris = [src];
  const picked = await t.store.pick(t.context);
  assert.match(picked, /^\/data\/app\/files\/wallpaper\/wp-[0-9a-f-]{36}\.jpg$/);
  assert.deepEqual(plain(t.picker.options[t.picker.options.length - 1]),
    { MIMEType: 'image/*', maxSelectNumber: 1 });
  assert.deepEqual(plain(t.image.decode), [{ width: 2560, height: 1920, format: 3 }]);
  assert.deepEqual(plain(t.image.packs),
    [{ format: 'image/jpeg', quality: 82, bufferSize: MAX_OUTPUT + 1, needsPackProperties: false }]);
  const writtenText = decode(t.fs.node(picked).data);
  assert.equal(writtenText, 'JFIF-PACKED:2560x1920:image/jpeg:82');
  assert.equal(writtenText.includes('EXIF-SECRET'), false);
  assert.equal(t.fs.node(picked).size, writtenText.length);
  assert.deepEqual(t.fs.filesIn(WALL_DIR), [picked]);
  assert.equal(t.fs.fds.size, 0);
  assert.equal(t.image.released.source, 1);
  assert.equal(t.image.released.pixel, 1);
  assert.equal(t.image.released.packer, 1);

  const old = WALL_DIR + '/wp-' + U1 + '.jpg';
  t.fs.putFile(old, 'OLD-JPEG');
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: old, blur: 0, glass: 0 });
  const second = await t.store.pick(t.context);
  assert.notEqual(second, picked);
  assert.ok(t.fs.node(picked) && t.fs.node(old) && t.fs.node(second));

  const small = '/data/media/small.jpg';
  t.fs.putFile(small, 'SMALL-DATA', { image: { width: 800, height: 600 } });
  t.picker.uris = [small];
  const third = await t.store.pick(t.context);
  assert.equal(decode(t.fs.node(third).data), 'JFIF-PACKED:800x600:image/jpeg:82');
  assert.deepEqual(plain(t.image.decode[t.image.decode.length - 1]), { width: 800, height: 600, format: 3 });
  assert.equal(t.fs.fds.size, 0);

  // 源体积超限：解码前拒绝
  const f1 = create(source);
  const huge = '/data/media/huge.jpg';
  f1.fs.putFile(huge, 'x', { reportedSize: MAX_INPUT + 1, image: { width: 100, height: 100 } });
  f1.picker.uris = [huge];
  await assert.rejects(f1.store.pick(f1.context));
  assert.equal(f1.image.sources, 0);
  assert.equal(f1.image.packs.length, 0);
  assert.deepEqual(f1.fs.filesIn(WALL_DIR), []);
  assert.equal(f1.fs.fds.size, 0);
  // 空文件
  const f2 = create(source);
  f2.fs.putFile('/data/media/zero.jpg', '', { image: { width: 100, height: 100 } });
  f2.picker.uris = ['/data/media/zero.jpg'];
  await assert.rejects(f2.store.pick(f2.context));
  assert.equal(f2.image.sources, 0);
  // 像素总量超限
  const f3 = create(source);
  f3.fs.putFile('/data/media/bomb.jpg', 'x', { image: { width: 20000, height: 20000 } });
  f3.picker.uris = ['/data/media/bomb.jpg'];
  await assert.rejects(f3.store.pick(f3.context));
  assert.equal(f3.image.decode.length, 0);
  assert.equal(f3.image.released.source, 1);
  assert.equal(f3.fs.fds.size, 0);
  // 解码/编码失败与空/超大输出
  for (const fault of ['decode', 'pack', 'empty', 'huge']) {
    const f = create(source);
    f.fs.putFile('/data/media/a.jpg', 'SRC', { image: { width: 100, height: 100 } });
    f.picker.uris = ['/data/media/a.jpg'];
    if (fault === 'decode') f.image.failDecode = true;
    if (fault === 'pack') f.image.failPack = true;
    if (fault === 'empty') f.image.emptyPack = true;
    if (fault === 'huge') f.image.hugePack = true;
    await assert.rejects(f.store.pick(f.context), 'fault ' + fault);
    assert.deepEqual(f.fs.filesIn(WALL_DIR), [], fault);
    assert.equal(f.fs.fds.size, 0, fault);
    assert.equal(f.image.released.pixel, fault === 'decode' ? 0 : 1, fault);
    assert.equal(f.image.released.packer, fault === 'decode' ? 0 : 1, fault);
    assert.equal(f.image.released.source, 1, fault);
  }
  // 写入/落盘/改名故障：临时文件清理
  for (const fault of ['short', 'fsync', 'rename']) {
    const f = create(source);
    f.fs.putFile('/data/media/a.jpg', 'SRC', { image: { width: 100, height: 100 } });
    f.picker.uris = ['/data/media/a.jpg'];
    if (fault === 'short') f.fs.shortWrite = true;
    if (fault === 'fsync') f.fs.fail.add('fsync');
    if (fault === 'rename') f.fs.fail.add('rename');
    await assert.rejects(f.store.pick(f.context), 'fault ' + fault);
    assert.deepEqual(f.fs.filesIn(WALL_DIR), [], fault);
    assert.equal(f.fs.fds.size, 0, fault);
  }
  // 存储目录不可用
  const f4 = create(source, { wallDir: false });
  f4.fs.putFile('/data/media/a.jpg', 'SRC', { image: { width: 100, height: 100 } });
  f4.picker.uris = ['/data/media/a.jpg'];
  f4.fs.fail.add('mkdir');
  await assert.rejects(f4.store.pick(f4.context));
  assert.equal(f4.image.sources, 0);
  await assert.rejects(t.store.pick({ filesDir: '' }));
  await assert.rejects(t.store.pick(null));
}

async function testSave(source) {
  const t = create(source);
  const valid = WALL_DIR + '/wp-' + U1 + '.jpg';
  t.fs.putFile(valid, 'JPEGDATA');
  const old = WALL_DIR + '/wp-' + U2 + '.jpg';
  t.fs.putFile(old, 'OLD');
  const foreign = WALL_DIR + '/keep.txt';
  t.fs.putFile(foreign, 'FOREIGN');
  const otherDir = '/data/app/files/other/wp-' + U3 + '.jpg';
  t.fs.putFile(otherDir, 'OTHER');
  const link = WALL_DIR + '/wp-' + U4 + '.jpg';
  t.fs.putSymlink(link, valid);
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: old, blur: 5, glass: 6 });
  const before = t.prefs.committed(STORE_NAME);
  const badChoices = [
    null,
    { kind: 'neon', path: '', blur: 0, glass: 0 },
    { kind: 'warm', path: '', blur: -1, glass: 0 },
    { kind: 'warm', path: '', blur: 0, glass: 101 },
    { kind: 'warm', path: '', blur: NaN, glass: 0 },
    { kind: 'warm', path: '', blur: Infinity, glass: 0 },
    { kind: 'warm', path: '', blur: '10', glass: 0 },
    { kind: 'photo', path: otherDir, blur: 0, glass: 0 },
    { kind: 'photo', path: foreign, blur: 0, glass: 0 },
    { kind: 'photo', path: link, blur: 0, glass: 0 },
    { kind: 'photo', path: WALL_DIR + '/../wallpaper/wp-' + U1 + '.jpg', blur: 0, glass: 0 },
    { kind: 'photo', path: 'file://' + valid, blur: 0, glass: 0 },
    { kind: 'photo', path: WALL_DIR + '/wp-' + U5 + '.jpg', blur: 0, glass: 0 },
    { kind: 'photo', path: '', blur: 0, glass: 0 }
  ];
  for (const choice of badChoices) {
    assert.equal(await t.store.save(t.context, choice), false, 'save 应拒绝 ' + JSON.stringify(choice));
  }
  assert.deepEqual(plain(t.prefs.committed(STORE_NAME)), plain(before));
  assert.ok(t.fs.node(old) && t.fs.node(valid) && t.fs.node(foreign) && t.fs.node(otherDir));
  assert.equal(t.fs.deleted.length, 0);
  for (const ctx of [null, { filesDir: '' }, { filesDir: 'relative' }, { filesDir: '/' }]) {
    assert.equal(await t.store.save(ctx, { kind: 'warm', path: '', blur: 0, glass: 0 }), false);
  }
  const stale = WALL_DIR + '/wp-' + U6 + '.jpg';
  t.fs.putFile(stale, 'STALE');
  assert.equal(await t.store.save(t.context, { kind: 'photo', path: valid, blur: 40, glass: 55 }), true);
  assert.deepEqual(plain(t.prefs.committed(STORE_NAME)), { kind: 'photo', path: valid, blur: 40, glass: 55 });
  assert.ok(t.fs.node(valid), '新图保留');
  assert.equal(t.fs.node(old), undefined, '旧图删除');
  assert.equal(t.fs.node(stale), undefined, '无用自建图删除');
  assert.ok(t.fs.node(foreign), '非自建文件保留');
  assert.ok(t.fs.node(otherDir), '其它目录文件保留');
  assert.ok(t.fs.node(link), '链接不被删除');
  for (const kind of ['warm', 'ocean', 'dusk', 'off']) {
    const cur = WALL_DIR + '/wp-' + U7 + '.jpg';
    t.fs.putFile(cur, 'CUR');
    t.prefs.seed(STORE_NAME, { kind: 'photo', path: cur, blur: 0, glass: 0 });
    assert.equal(await t.store.save(t.context, { kind, path: cur, blur: 0, glass: 100 }), true, kind);
    assert.deepEqual(plain(t.prefs.committed(STORE_NAME)), { kind, path: '', blur: 0, glass: 100 }, kind);
    assert.equal(t.fs.node(cur), undefined, kind + ' 清理旧图');
    assert.ok(t.fs.node(foreign) && t.fs.node(otherDir), kind + ' 保留其它文件');
  }

  const f = create(source);
  const prev = WALL_DIR + '/wp-' + U1 + '.jpg';
  const next = WALL_DIR + '/wp-' + U2 + '.jpg';
  const keep = WALL_DIR + '/keep.bin';
  f.fs.putFile(prev, 'PREV');
  f.fs.putFile(next, 'NEXT');
  f.fs.putFile(keep, 'KEEP');
  f.prefs.seed(STORE_NAME, { kind: 'photo', path: prev, blur: 1, glass: 2 });
  f.prefs.failFlush = true;
  assert.equal(await f.store.save(f.context, { kind: 'photo', path: next, blur: 3, glass: 4 }), false);
  assert.ok(f.fs.node(prev), 'flush 失败旧图保留');
  assert.ok(f.fs.node(next), 'flush 失败待选图保留');
  assert.ok(f.fs.node(keep));
  assert.deepEqual(plain(f.prefs.committed(STORE_NAME)), { kind: 'photo', path: prev, blur: 1, glass: 2 });
  assert.equal(f.fs.deleted.length, 0);

  const fp = create(source);
  const prevPut = WALL_DIR + '/wp-' + U1 + '.jpg';
  fp.fs.putFile(prevPut, 'PREV');
  fp.prefs.seed(STORE_NAME, { kind: 'photo', path: prevPut, blur: 1, glass: 2 });
  fp.prefs.failPutKey = 'glass';
  assert.equal(await fp.store.save(fp.context, { kind: 'warm', path: '', blur: 10, glass: 20 }), false);
  assert.ok(fp.fs.node(prevPut));
  assert.deepEqual(plain(fp.prefs.committed(STORE_NAME)), { kind: 'photo', path: prevPut, blur: 1, glass: 2 });

  const fg = create(source);
  const prevGet = WALL_DIR + '/wp-' + U1 + '.jpg';
  fg.fs.putFile(prevGet, 'PREV');
  fg.prefs.seed(STORE_NAME, { kind: 'photo', path: prevGet, blur: 0, glass: 0 });
  fg.prefs.failGet = true;
  assert.equal(await fg.store.save(fg.context, { kind: 'off', path: '', blur: 0, glass: 0 }), false);
  assert.ok(fg.fs.node(prevGet));

  const fe = create(source);
  const emptyName = WALL_DIR + '/wp-' + U1 + '.jpg';
  fe.fs.putFile(emptyName, '');
  assert.equal(await fe.store.save(fe.context, { kind: 'photo', path: emptyName, blur: 0, glass: 0 }), false);
  const dirName = WALL_DIR + '/wp-' + U2 + '.jpg';
  fe.fs.putDir(dirName);
  assert.equal(await fe.store.save(fe.context, { kind: 'photo', path: dirName, blur: 0, glass: 0 }), false);
}

async function testDiscard(source) {
  const t = create(source);
  const applied = WALL_DIR + '/wp-' + U1 + '.jpg';
  const pending = WALL_DIR + '/wp-' + U2 + '.jpg';
  const foreign = WALL_DIR + '/photo.jpg';
  const otherDir = '/data/app/files/other/wp-' + U3 + '.jpg';
  const link = WALL_DIR + '/wp-' + U4 + '.jpg';
  const dirName = WALL_DIR + '/wp-' + U5 + '.jpg';
  t.fs.putFile(applied, 'APPLIED');
  t.fs.putFile(pending, 'PENDING');
  t.fs.putFile(foreign, 'FOREIGN');
  t.fs.putFile(otherDir, 'OTHER');
  t.fs.putSymlink(link, pending);
  t.fs.putDir(dirName);
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: applied, blur: 0, glass: 0 });
  for (const path of ['', foreign, otherDir, 'file://' + pending, WALL_DIR + '/../wallpaper/wp-' + U2 + '.jpg',
    link, dirName, WALL_DIR, '/etc/passwd', WALL_DIR + '/wp-' + U5 + '.jpg/']) {
    await t.store.discard(t.context, path);
  }
  assert.ok(t.fs.node(pending) && t.fs.node(applied) && t.fs.node(foreign) && t.fs.node(otherDir));
  assert.ok(t.fs.node(link), '链接不被删除');
  await t.store.discard(t.context, applied);
  assert.ok(t.fs.node(applied), '已应用图保留');
  await t.store.discard(t.context, pending);
  assert.equal(t.fs.node(pending), undefined);
  assert.ok(t.fs.node(applied) && t.fs.node(foreign) && t.fs.node(otherDir));
  assert.deepEqual(t.fs.deleted, [pending]);

  const t2 = create(source);
  const p2 = WALL_DIR + '/wp-' + U2 + '.jpg';
  t2.fs.putFile(p2, 'PENDING');
  t2.prefs.failGet = true;
  await t2.store.discard(t2.context, p2);
  assert.ok(t2.fs.node(p2), '无法确认已应用时保留');
  t2.prefs.failGet = false;
  await t2.store.discard({ filesDir: '' }, p2);
  await t2.store.discard(null, p2);
  assert.ok(t2.fs.node(p2));
  t2.prefs.seed(STORE_NAME, { kind: 'off', path: '', blur: 0, glass: 0 });
  t2.fs.fail.add('unlink');
  await t2.store.discard(t2.context, p2);
  assert.ok(t2.fs.node(p2));
}

async function testFlow(source) {
  const t = create(source);
  const a = WALL_DIR + '/wp-' + U1 + '.jpg';
  t.fs.putFile(a, 'APPLIED-A');
  t.prefs.seed(STORE_NAME, { kind: 'photo', path: a, blur: 10, glass: 20 });
  const src = '/data/media/b.jpg';
  t.fs.putFile(src, 'SRC', { image: { width: 3000, height: 4000 } });
  t.picker.uris = [src];
  const b = await t.store.pick(t.context);
  assert.match(b, /^\/data\/app\/files\/wallpaper\/wp-[0-9a-f-]{36}\.jpg$/);
  assert.ok(t.fs.node(a), '选新图后旧图仍在');
  assert.ok(t.fs.node(b));
  assert.deepEqual(plain(t.image.decode[t.image.decode.length - 1]), { width: 1920, height: 2560, format: 3 });
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'photo', path: a, blur: 10, glass: 20 });
  assert.equal(await t.store.save(t.context, { kind: 'photo', path: b, blur: 50, glass: 60 }), true);
  assert.equal(t.fs.node(a), undefined);
  assert.ok(t.fs.node(b));
  assert.deepEqual(plain(await t.store.load({ filesDir: FILES_DIR + '/' })),
    { kind: 'photo', path: b, blur: 50, glass: 60 });
  const c = await t.store.pick(t.context);
  await t.store.discard(t.context, c);
  assert.equal(t.fs.node(c), undefined);
  assert.ok(t.fs.node(b));
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'photo', path: b, blur: 50, glass: 60 });
  assert.equal(await t.store.save(t.context, { kind: 'dusk', path: '', blur: 0, glass: 100 }), true);
  assert.equal(t.fs.node(b), undefined);
  assert.deepEqual(plain(await t.store.load(t.context)), { kind: 'dusk', path: '', blur: 0, glass: 100 });
}

async function verify(source) {
  const problems = staticProblems(source);
  assert.deepEqual(problems, [], '静态约束失败：' + problems.join('；'));
  await testLoad(source);
  await testPick(source);
  await testSave(source);
  await testDiscard(source);
  await testFlow(source);
}

await verify(source);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['maxSelectNumber: 1', 'maxSelectNumber: 4'],
    ['MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE,', 'MIMEType: photoAccessHelper.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE,'],
    ['const JPEG_QUALITY: number = 82;', 'const JPEG_QUALITY: number = 92;'],
    ['const MAX_SIDE: number = 2560;', 'const MAX_SIDE: number = 4096;'],
    ['const MAX_INPUT_BYTES: number = 32 * 1024 * 1024;', 'const MAX_INPUT_BYTES: number = 64 * 1024 * 1024;'],
    ['const MAX_OUTPUT_BYTES: number = 6 * 1024 * 1024;', 'const MAX_OUTPUT_BYTES: number = 8 * 1024 * 1024;'],
    ["      if (!isOwnedImage(context, choice.path)) {\n        return false;\n      }", "      if (false) {\n        return false;\n      }"],
    ["removeUnusedImages(context, storedPath);", "removeUnusedImages(context, '');"],
    ["if (applied === path) {\n      return;\n    }", "if (false) {\n      return;\n    }"],
    ['const scale: number = longest > MAX_SIDE ? MAX_SIDE / longest : 1;', 'const scale: number = 1;'],
    ["throw err instanceof Error ? err : new Error('wallpaper pick failed');", 'throw err as Error;'],
    ['return finalPath;', "return 'file://' + finalPath;"],
    ['if (raw < 0) {\n    return 0;\n  }', 'if (raw < 0) {\n    return 1;\n  }'],
    ["kind === 'dusk' || ", ''],
    ['      await store.flush();\n    } catch (_err) {\n      return false;\n    }\n    removeUnusedImages(context, storedPath);\n    return true;',
      '      removeUnusedImages(context, storedPath);\n      await store.flush();\n    } catch (_err) {\n      return false;\n    }\n    return true;'],
    ['          fs.unlinkSync(tempPath);', '          tempPath.length;'],
    ["format: 'image/jpeg',", "format: 'image/png',"],
    ["const kind: string = isChoiceKind(storedKind) ? storedKind : KIND_OFF;", 'const kind: string = storedKind;']
  ];
  for (const [from, to] of mutations) {
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source, '无效变异 ' + from);
    await assert.rejects(verify(mutated), '未检出回归 ' + from);
  }
}

console.log('PASS 手机自定义背景存储：选图重编码、归属校验、旧图保留与取消清理');