#!/usr/bin/env node
/** 执行原生扫描和 OCR 的实际 ArkTS 方法。内存模拟临时描述符，不打开文件、不调用系统服务。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { setImmediate as flush } from 'node:timers/promises';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const shared = name => read('platform/src/main/ets/system/' + name + '.ets');
const page = read('phone/src/main/ets/mobile/MobileScan.ets');
const scans = shared('DocumentScan');
const picker = shared('FilePicker');
const ocr = shared('OcrService');

function method(source, prefix) {
  const start = source.indexOf(prefix);
  const end = source.indexOf('\n}', start);
  assert(start >= 0 && end > start, '缺少方法 ' + prefix);
  return source.slice(start, end + 2);
}

function fixture(view, scan, files, text) {
  const component = view.slice(view.indexOf('export function mobileScanAvailable'), view.indexOf('  build()'))
    .replace('@Component', '').replace('export struct MobileScanner', 'class MobileScanner')
    .replaceAll('@State ', '').replaceAll('@Prop ', '');
  const src = [
    files.match(/export const MAX_ATTACHMENT_BYTES:[^;]+;/)[0],
    scan.match(/export const SCAN_PAGE_LIMIT:[^;]+;/)[0],
    method(files, 'function mediaTypeOf('), method(files, 'function outcomeOf('),
    method(files, 'async function readScanAttachment('), method(text, 'class OcrService '),
    method(scan, 'function scanExtension('), method(scan, 'async function scanJpegPreview('),
    method(scan, 'async function readScanSelection('),
    component, '}', '({ MobileScanner, mobileScanAvailable, scanConfig, scanResult, OcrService })'
  ].join('\n').replaceAll('export ', '');
  assert.doesNotMatch(src, /hilog\.|console\.|copyFile|writeSync|upload|sendPrompt|runJavaScript|requestPermissionsFromUser/);
  assert.match(view, /if \(this\.showScanner\) \{\s*DocumentScanner\(/);
  assert.match(view, /this\.accept\(code, saveType, uris\)/);
  const active = new Map();
  const released = [];
  const opened = [];
  const previewSizes = [];
  const decodeSizes = [];
  const sources = [];
  const recognizeCalls = [];
  const rewound = new Set();
  const config = { sheet: true, sdkApiVersion: 26, ocr: true, doc: true, selected: ['photo'] };
  let serial = 0;
  let chooserCalls = 0;
  let decodeCalls = 0;
  const system = {
    deviceInfo: config,
    canIUse: name => name === 'SystemCapability.AI.Component.DocScan' ? config.doc :
      name === 'SystemCapability.AI.OCR.TextRecognition' && config.ocr,
    DocType: { DOC: 0, SHEET: 1 }, SaveOption: { JPG: 0, PDF: 1, EXCEL: 2 },
    ScanSaveKind: { JPG: 0, PDF: 1, EXCEL: 2 },
    PickOutcome: { PICKED: 'picked', FAILED: 'failed', TOO_LARGE: 'too_large' },
    DocumentScannerConfig: class {},
    DocumentScannerController: class {
      isSheetDetectionSupported() {
        assert(config.sdkApiVersion >= 26);
        return config.sheet;
      }
    },
    photoAccessHelper: {
      PhotoViewMIMETypes: { IMAGE_TYPE: 'image' },
      PhotoViewPicker: class {
        async select(options) {
          chooserCalls++;
          assert.equal(options.maxSelectNumber, 1);
          if (config.cancel) throw { code: 13900020 };
          if (config.failed) throw Error('picker error');
          return { photoUris: config.selected };
        }
      }
    },
    fs: {
      OpenMode: { READ_ONLY: 1 },
      openSync(uri, flags) {
        assert.equal(flags, 1);
        if (uri === 'denied') throw Error('denied');
        opened.push(uri);
        const fd = ++serial;
        active.set(fd, uri);
        return { fd };
      },
      statSync(fd) {
        const uri = active.get(fd);
        return { size: uri === 'large' ? 16 * 1024 * 1024 + 1 : uri === 'zero' ? 0 : 3 };
      },
      async read(fd, bytes) {
        assert(active.has(fd));
        assert.equal(bytes.byteLength, 3);
        new Uint8Array(bytes).set([1, 2, 3]);
        return active.get(fd) === 'short' ? 2 : 3;
      },
      lseek(fd, offset) {
        assert.equal(offset, 0);
        if (active.get(fd) === 'pipe') throw Error('not seekable');
        rewound.add(fd);
        return 0;
      },
      closeSync(file) { assert(active.delete(file.fd), '不得重复关闭文件'); }
    },
    util: { generateRandomUUID: () => String(++serial),
      Base64Helper: class {
        async encodeToString(bytes) { return Buffer.from(bytes).toString('base64'); }
        decodeSync() { throw Error('不得同步解码'); }
        async decode(text) {
          decodeCalls++;
          const bytes = Buffer.from(text, 'base64');
          const zero = bytes.indexOf(0);
          const marker = (zero >= 0 ? bytes.subarray(0, zero) : bytes).toString('utf8');
          if (config.afterDecode !== undefined) { config.afterDecode(marker); }
          if (config.decodeFail === marker || config.decodeFail === true) throw Error('decode');
          if (config.decodeShort === marker) return new Uint8Array(bytes.length - 1);
          return new Uint8Array(bytes);
        }
      } },
    image: {
      PixelMapFormat: { RGBA_8888: 3 },
      createImageSource(input) {
        let uri;
        if (typeof input === 'number') {
          uri = active.get(input);
        } else {
          assert(input !== undefined && input !== null && typeof input !== 'number' &&
            typeof input.byteLength === 'number', '仅接受内存图片缓冲区');
          const view = new Uint8Array(input);
          const head = Buffer.from(view.subarray(0, Math.min(view.length, 64)));
          const zero = head.indexOf(0);
          const marker = (zero >= 0 ? head.subarray(0, zero) : head).toString('utf8');
          uri = 'mem-' + (marker.length > 0 ? marker : 'big');
          sources.push(uri);
          if (config.sourceFail === marker) throw Error('source');
        }
        const key = uri.startsWith('mem-') ? uri.slice(4) : uri;
        return {
          async getImageInfo() {
            if (key === 'info-error') throw Error('info');
            if (key === 'invalid-size') return { size: { width: 0, height: 100 } };
            if (key === 'small') return { size: { width: 100, height: 50 } };
            if (key === 'tall') return { size: { width: 1, height: 20000000 } };
            return { size: key === 'wide' ? { width: 8000, height: 4000 } : { width: 6000, height: 8000 } };
          },
          async createPixelMap(options) {
            assert.equal(options.desiredPixelFormat, 3);
            assert(options.desiredSize === undefined || options.desiredSize.width * options.desiredSize.height <= 12 * 1024 * 1024);
            if (key === 'decode') throw Error('decode');
            const size = options.desiredSize;
            decodeSizes.push([uri, size === undefined ? null : [size.width, size.height]]);
            if (config.afterPixelMap !== undefined) { config.afterPixelMap(key); }
            return {
              uri, fd: input, size,
              async getImageInfo() {
                return { size: key === 'unscaled' ? { width: 6000, height: 8000 } : size };
              },
              async release() { released.push('pixels-' + uri); }
            };
          },
          async release() { released.push('source-' + uri); }
        };
      },
      createImagePacker() {
        let input;
        return {
          async packToData(pixels, options) {
            input = pixels;
            assert(rewound.has(pixels.fd));
            assert.equal(options.format, 'image/jpeg');
            assert.equal(options.needsPackProperties, false);
            assert(options.bufferSize <= 24 * 1024 + 1);
            previewSizes.push([pixels.size.width, pixels.size.height]);
            if (pixels.uri === 'pack-error') throw Error('pack');
            if (pixels.uri === 'oversize') return new ArrayBuffer(24 * 1024 + 1);
            if (pixels.uri === 'empty-preview') return new ArrayBuffer(0);
            if (pixels.uri === 'limit') return new ArrayBuffer(24 * 1024);
            return Uint8Array.of(0xff, 0xd8, 0xff, 0xd9).buffer;
          },
          async release() { released.push('packer-' + input.uri); }
        };
      }
    },
    textRecognition: {
      async recognizeText({pixelMap}) {
        const key = pixelMap.uri.startsWith('mem-') ? pixelMap.uri.slice(4) : pixelMap.uri;
        recognizeCalls.push(pixelMap.uri);
        if (key === 'error') throw Error('ocr');
        const value = key === 'blank' ? ' ' : key === 'spaced' ? '  原文\n' : 'text-' + key;
        if (config.afterRecognize !== undefined) { config.afterRecognize(key); }
        return { value: key === 'empty' ? undefined : value };
      }
    }
  };
  return { ...runInNewContext(stripTypeScriptTypes(src), system), config, opened, released, active, previewSizes,
    decodeSizes, sources, recognizeCalls, decodeCalls: () => decodeCalls, chooserCalls: () => chooserCalls };
}

async function verify(view = page, scan = scans, files = picker, text = ocr) {
  const f = fixture(view, scan, files, text);
  const { config, mobileScanAvailable, scanConfig, MobileScanner, OcrService } = f;
  assert.equal(f.chooserCalls(), 0);
  assert.equal(mobileScanAvailable('unknown'), false);
  config.sheet = false;
  assert.equal(mobileScanAvailable('sheet'), false);
  config.sdkApiVersion = 23;
  assert.equal(mobileScanAvailable('sheet'), true, '旧系统不调用 API 26 控制器');
  config.doc = false;
  assert.equal(mobileScanAvailable('document'), false);
  assert.equal(mobileScanAvailable('ocr'), true);
  assert.equal(mobileScanAvailable('recognize'), false);
  config.doc = true;
  config.ocr = false;
  assert.equal(mobileScanAvailable('recognize'), false);
  assert.equal(mobileScanAvailable('ocr'), false);
  config.ocr = true;
  for (const [mode, type, formats] of [['document', 0, [0, 1]], ['sheet', 1, [2]], ['recognize', 0, [0]]]) {
    const cfg = scanConfig(mode);
    assert.deepEqual([...cfg.supportType], [type]);
    assert.deepEqual([...cfg.saveOptions], formats);
    assert.equal(cfg.maxShotCount, 10);
  }

  const run = (mode, format, uris, code = 200) => f.scanResult(mode, code, format, uris, () => true);
  assert.equal((await run('document', 0, [], -1)).status, 'cancelled');
  assert.equal((await run('document', 0, [], 1008601001)).status, 'failed');
  assert.equal((await run('sheet', 0, ['photo'])).status, 'unsupported');
  assert.equal((await run('recognize', 1, ['pdf'])).status, 'failed');
  assert.equal((await run('document', 0, Array(11).fill('page'))).status, 'failed');
  assert.equal((await f.scanResult('document', 200, 0, ['old-request'], () => false)).status, 'cancelled');
  assert.equal(f.opened.length, 0);
  for (const [mode, format, ext, mime] of [
    ['document', 0, 'jpg', 'image/jpeg'], ['document', 1, 'pdf', 'application/pdf'],
    ['sheet', 2, 'xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
  ]) {
    const result = await run(mode, format, ['sensitive-uri']);
    assert.equal(result.status, 'ok');
    const file = result.files[0];
    assert.equal(file.uri, ext === 'jpg' ? 'data:image/jpeg;base64,/9j/2Q==' : '');
    assert.equal(file.mediaType, mime);
    assert.equal(file.bytes, 3);
    assert.equal(file.base64, 'AQID');
    assert(file.name.endsWith('.' + ext));
    assert(!JSON.stringify(result).includes('sensitive-uri'));
  }
  assert.deepEqual(f.released.splice(0), ['packer-sensitive-uri', 'pixels-sensitive-uri', 'source-sensitive-uri']);
  const wide = await run('document', 0, ['wide']);
  assert.equal(wide.files[0].uri, 'data:image/jpeg;base64,/9j/2Q==');
  assert.deepEqual(f.previewSizes, [[120, 160], [160, 80]], '先按比例缩放再编码');
  const limit = await run('document', 0, ['limit']);
  assert.equal(limit.files[0].uri.length, 32791, '最长预览 URI 受限');
  f.released.length = 0;
  for (const [uri, expected] of [
    ['pipe', []], ['decode', ['source']], ['unscaled', ['pixels', 'source']],
    ['pack-error', ['packer', 'pixels', 'source']], ['oversize', ['packer', 'pixels', 'source']],
    ['empty-preview', ['packer', 'pixels', 'source']]
  ]) {
    const fallback = await run('document', 0, [uri]);
    assert.equal(fallback.status, 'ok', '缩略失败时保留原图');
    assert.equal(fallback.files[0].uri, '');
    assert.equal(fallback.files[0].base64, 'AQID');
    assert.deepEqual(f.released.splice(0), expected.map(step => step + '-' + uri));
  }
  assert.equal((await run('document', 1, ['large'])).status, 'too-large');
  const pending = run('document', 0, ['one', 'short', 'zero', 'denied', 'two']);
  assert.equal(f.active.size, 4, '临时 URI 必须在回调返回前全部打开');
  const partial = await pending;
  assert.equal(partial.status, 'partial');
  assert.equal(partial.failedCount, 3);
  assert.equal(partial.files.length, 2);
  assert.notEqual(partial.files[0].name, partial.files[1].name);
  assert.equal(f.released.length, 6, '仅有效的两张图片应解码预览');
  f.released.length = 0;
  const pages = await run('recognize', 0, ['first', 'decode', 'error', 'last']);
  assert.equal(pages.status, 'partial');
  assert.equal(pages.text, 'text-first\n\ntext-last');
  assert.equal(pages.failedCount, 2);
  assert.deepEqual(f.released, ['pixels-first', 'source-first', 'source-decode', 'pixels-error',
    'source-error', 'pixels-last', 'source-last']);
  assert.equal((await run('recognize', 0, ['blank'])).status, 'empty');

  const responses = [];
  function mount(mode) {
    const component = Object.assign(new MobileScanner(), {
      mode, requestId: 42, onResult(id, result) { responses.push([id, result.status, result.text]); }
    });
    component.aboutToAppear();
    return component;
  }
  const scanner = mount('document');
  scanner.accept(200, 1, ['page']);
  scanner.accept(200, 1, ['duplicate']);
  await flush();
  assert.deepEqual(responses.splice(0), [[42, 'ok', '']]);
  assert(!f.opened.includes('duplicate'));
  const stale = mount('recognize');
  stale.accept(200, 0, ['cancelled', 'skipped']);
  stale.aboutToDisappear();
  await flush();
  assert(!f.released.includes('source-skipped'));
  const replaced = mount('ocr');
  replaced.requestId++;
  await flush();
  assert(!f.opened.includes('photo'), '相册在请求过期后才返回时不再读取图片');
  assert.deepEqual(responses, []);
  for (const [opts, status, value] of [
    [{ selected: ['photo'] }, 'ok', 'text-photo'], [{ selected: ['blank'] }, 'empty', ''],
    [{ selected: [] }, 'cancelled', ''], [{ cancel: true }, 'cancelled', ''],
    [{ cancel: false, failed: true }, 'failed', ''], [{ ocr: false }, 'unsupported', '']
  ]) {
    Object.assign(config, opts);
    mount('ocr');
    await flush();
    assert.deepEqual(responses.splice(0), [[42, status, value]]);
  }
  assert.equal(f.active.size, 0, '所有异常和取消路径都关闭文件');

  const dataUrl = (marker, mediaType = 'image/png') =>
    'data:' + mediaType + ';base64,' + Buffer.from(marker).toString('base64');
  const dataStart = text.indexOf('static async recognizeDataUrl(');
  const dataEnd = text.indexOf('/** 校验 data URL', dataStart);
  assert(dataStart >= 0 && dataEnd > dataStart, '缺少内存图片识别入口');
  const dataSource = text.slice(dataStart);
  assert.doesNotMatch(dataSource, /fs\.|fileIo|openSync|write|copyFile|hilog|console|fetch|http|upload|persist|decodeSync|createImageSource\(fd\)/);
  assert.match(dataSource, /new util\.Base64Helper\(\)\.decode\(payload\)/);

  f.released.length = 0;
  f.decodeSizes.length = 0;
  f.sources.length = 0;
  f.recognizeCalls.length = 0;
  for (const key of ['decodeFail', 'decodeShort', 'sourceFail', 'afterDecode', 'afterPixelMap', 'afterRecognize']) {
    config[key] = undefined;
  }
  for (const [mediaType, marker, expected] of [
    ['image/png', 'normal', 'text-normal'],
    ['image/jpeg', 'wide', 'text-wide'],
    ['image/webp', 'spaced', '  原文\n'],
    ['image/gif', 'small', 'text-small']
  ]) {
    const beforeRelease = f.released.length;
    const uri = 'mem-' + marker;
    assert.equal(await OcrService.recognizeDataUrl(dataUrl(marker, mediaType), () => true), expected);
    assert.deepEqual(f.released.slice(beforeRelease), ['pixels-' + uri, 'source-' + uri]);
  }
  assert.deepEqual(f.decodeSizes[0], ['mem-normal', [3072, 4096]], '大图等比缩放到 48 MiB 内');
  const wideSize = f.decodeSizes[1][1];
  assert(wideSize[0] * wideSize[1] <= 12 * 1024 * 1024 && Math.abs(wideSize[0] / wideSize[1] - 2) < 0.01,
    '宽图保持比例且不超像素上限');
  assert.equal(f.decodeSizes[3][1], null, '小图不放缩');
  f.released.length = 0;
  assert.equal(await OcrService.recognizeDataUrl(dataUrl('blank'), () => true), '', '仅空白视为无文字');
  assert.equal(await OcrService.recognizeDataUrl(dataUrl('empty'), () => true), '', '识别结果缺省视为无文字');
  assert.deepEqual(f.released.splice(0), ['pixels-mem-blank', 'source-mem-blank',
    'pixels-mem-empty', 'source-mem-empty']);
  f.decodeSizes.length = 0;
  let tallText = '';
  try {
    tallText = await OcrService.recognizeDataUrl(dataUrl('tall'), () => true);
  } catch (err) {
    assert.fail('极端长图识别异常: ' + err.message);
  }
  assert.equal(tallText, 'text-tall');
  assert.deepEqual(f.decodeSizes, [['mem-tall', [1, 12 * 1024 * 1024]]], '极端长图也不超过 12M 像素');
  assert.deepEqual(f.released.splice(0), ['pixels-mem-tall', 'source-mem-tall']);

  const decodesBeforeInvalid = f.decodeCalls();
  for (const bad of [
    '', 'http://example.com/a.png', 'data:image/svg+xml;base64,AAAA', 'data:image/bmp;base64,AAAA',
    'data:image/PNG;base64,AAAA', 'data:image/png;charset=utf-8;base64,AAAA', 'data:image/png;base64,',
    'data:image/png;base64,AAA', 'data:image/png;base64,AAAA=', 'data:image/png;base64,AA=A',
    'data:image/png;base64,AAA AAAAAA', 'data:image/png;base64,AAA\nAAAAA',
    'data:image/png;base64,A-_AAAAA', 'data:image/png;base64,AB==', 'data:image/png;base64,AAB=',
    'data:image/png;base64,===='
  ]) {
    await assert.rejects(OcrService.recognizeDataUrl(bad, () => true), /Invalid|failed/, '拒绝非法 data URL ' + JSON.stringify(bad));
  }
  const maxChars = Math.ceil((16 * 1024 * 1024) / 3) * 4;
  await assert.rejects(OcrService.recognizeDataUrl('data:image/png;base64,' + 'A'.repeat(maxChars + 4), () => true),
    /Invalid|failed/, '超长 data URL 拒绝');
  await assert.rejects(OcrService.recognizeDataUrl('data:image/png;base64,' + 'A'.repeat(maxChars), () => true),
    /Invalid|failed/, '解码后超过 16 MiB 拒绝');
  assert.equal(f.decodeCalls(), decodesBeforeInvalid, '格式或容量非法时不得解码');
  assert.equal(f.released.length, 0);
  f.sources.length = 0;

  config.decodeFail = true;
  await assert.rejects(OcrService.recognizeDataUrl(dataUrl('normal'), () => true), /Invalid|failed/, 'Base64 解码异常');
  config.decodeFail = undefined;
  assert.equal(f.sources.length, 0, '解码失败不创建来源');
  config.decodeShort = 'normal';
  await assert.rejects(OcrService.recognizeDataUrl(dataUrl('normal'), () => true), /Invalid|failed/, '解码长度不符');
  config.decodeShort = undefined;
  assert.equal(f.sources.length, 0);
  for (const [marker, expected] of [
    ['info-error', ['source-mem-info-error']],
    ['decode', ['source-mem-decode']],
    ['error', ['pixels-mem-error', 'source-mem-error']],
    ['invalid-size', ['source-mem-invalid-size']]
  ]) {
    await assert.rejects(OcrService.recognizeDataUrl(dataUrl(marker), () => true), /Invalid|failed/, '失败 ' + marker);
    assert.deepEqual(f.released.splice(0), expected, '失败路径释放 ' + marker);
  }
  config.sourceFail = 'source-fail';
  await assert.rejects(OcrService.recognizeDataUrl(dataUrl('source-fail'), () => true), /Invalid|failed/, '图片来源创建失败');
  config.sourceFail = undefined;
  assert.equal(f.released.length, 0);
  const decodesBeforeCancel = f.decodeCalls();

  let live = true;
  f.sources.length = 0;
  f.recognizeCalls.length = 0;
  assert.equal(await OcrService.recognizeDataUrl(dataUrl('normal'), () => false), '');
  let expiredBad = '';
  try {
    expiredBad = await OcrService.recognizeDataUrl('data:image/svg+xml;base64,AAAA', () => false);
  } catch (err) {
    assert.fail('过期优先返回空: ' + err.message);
  }
  assert.equal(expiredBad, '', '过期优先返回空');
  assert.equal(f.decodeCalls(), decodesBeforeCancel, '过期请求不解码');
  assert.equal(f.sources.length, 0);
  assert.equal(f.released.length, 0);
  config.afterDecode = () => { live = false; };
  assert.equal(await OcrService.recognizeDataUrl(dataUrl('normal'), () => live), '', '解码后过期返回空');
  config.afterDecode = undefined;
  assert.equal(f.sources.length, 0, '过期后不创建 ImageSource');
  live = true;
  config.afterPixelMap = () => { live = false; };
  assert.equal(await OcrService.recognizeDataUrl(dataUrl('normal'), () => live), '', '解码位图后过期返回空');
  config.afterPixelMap = undefined;
  assert.deepEqual(f.released.splice(0), ['pixels-mem-normal', 'source-mem-normal']);
  assert.equal(f.recognizeCalls.length, 0, '过期后不调用文字识别');
  live = true;
  config.afterRecognize = () => { live = false; };
  assert.equal(await OcrService.recognizeDataUrl(dataUrl('normal'), () => live), '', '识别后过期返回空');
  config.afterRecognize = undefined;
  assert.equal(f.recognizeCalls.length, 1);
  assert.deepEqual(f.released.splice(0), ['pixels-mem-normal', 'source-mem-normal']);
}

await verify();
if (process.argv.includes('--self-test')) {
  for (const [index, before, after] of [
    [0, 'deviceInfo.sdkApiVersion >= 26', 'true'],
    [0, 'format === SaveOption.EXCEL', 'true'],
    [0, 'this.requestId === this.startedId', 'true'],
    [0, '|| !this.showScanner', ''],
    [1, 'fs.closeSync(file);', ''],
    [1, 'if (!current())', 'if (false)'],
    [1, 'maxSide: number = 160', 'maxSide: number = 640'],
    [1, 'needsPackProperties: false', 'needsPackProperties: true'],
    [1, 'data.byteLength > maxBytes', 'false'],
    [1, 'await packer.release();', ''],
    [1, 'await pixels.release();', ''],
    [1, 'await source.release();', ''],
    [1, 'await scanJpegPreview(file.fd)', "'data:image/jpeg;base64,' + picked.base64"],
    [3, 'current !== undefined && !current()', 'false'],
    [2, 'if (read !== size)', 'if (false)'],
    [2, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'],
    [3, 'await source.release();', ''],
    [3, 'await pixelMap.release();', ''],
    [3, 'if (!current()) {', 'if (false) {'],
    [3, 'decoded.byteLength !== expected', 'false'],
    [3, 'bytes > maxBytes', 'false'],
    [3, 'targetWidth * targetHeight > maxPixels', 'false']
  ]) {
    const args = [page, scans, picker, ocr];
    assert(args[index].includes(before), '变异未命中 ' + before);
    args[index] = args[index].replace(before, after);
    await assert.rejects(verify(...args), assert.AssertionError, '未检出回归 ' + before);
  }
}
console.log('PASS 手机扫描附件、受限 JPG 缩略图、表格能力核验、相册和逐页 OCR、取消隔离、失败清理');
