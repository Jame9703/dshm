#!/usr/bin/env node
/**
 * 手机历史图片复制/保存门禁：
 * 静态核对 MobileImageActions.ets 的 ArkTS 严格子集、本机数据 URL、16MiB/12MP 限制、
 * 系统保存与像素剪贴板调用、资源释放及 MobileSessionExport.writeExport 复用；
 * 并在隔离 VM 中执行真实函数：非法动作/数据、恶意文件名、16MiB 与 12MP 边界、
 * 取消、跨会话 current 失效、异常、短写与 PixelMap/ImageSource 释放。
 * 用法：node tools/check-mobile-image-actions.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const SOURCE = 'phone/src/main/ets/mobile/MobileImageActions.ets';
const source = readFileSync(new URL('../' + SOURCE, import.meta.url), 'utf8');

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f]);
const PNG_SRC = 'data:image/png;base64,' + PNG_BYTES.toString('base64');
const MEDIA_CASES = [
  ['data:image/png;base64,', PNG_SRC.slice('data:image/png;base64,'.length)],
  ['data:image/jpeg;base64,', '/9j/'],
  ['data:image/gif;base64,', 'R0lGODlh'],
  ['data:image/webp;base64,', 'UklGRg==']
];

// 16MiB 边界：base64 每 4 字符为 3 字节；最后一组 'ABC=' 为 2 字节，'AB==' 为 1 字节。
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const THUMBNAIL_MAX_BYTES = 24 * 1024;
const OVER_SOURCE = 'data:image/png;base64,' + 'A'.repeat(5592405 * 4) + 'ABC=';
const EXACT_SOURCE = 'data:image/png;base64,' + 'A'.repeat(5592405 * 4) + 'AB==';

assert.equal((OVER_SOURCE.length - 'data:image/png;base64,'.length) * 3 / 4 - 1, MAX_SOURCE_BYTES + 1);
assert.equal((EXACT_SOURCE.length - 'data:image/png;base64,'.length) * 3 / 4 - 2, MAX_SOURCE_BYTES);

function verifyStatic(text) {
  assert.match(text, /export async function runImageAction\(action: string, source: string, name: string,\s*context: common\.Context, current: \(\) => boolean\): Promise<string> \{/,
    'runImageAction 导出签名必须与约定一致');
  assert.match(text, /export async function shareImageSource\(source: string, name: string, current: \(\) => boolean,\s*share: \(name: string, bytes: ArrayBuffer, current: \(\) => boolean\) => Promise<boolean>\): Promise<boolean> \{/,
    'shareImageSource 导出签名必须与约定一致');
  assert.match(text, /export async function workspaceImageThumbnail\(data: string, mediaType: string\): Promise<string> \{/,
    'workspaceImageThumbnail 导出签名必须与约定一致');
  for (const part of [
    "import { util } from '@kit.ArkTS';",
    "import { picker } from '@kit.CoreFileKit';",
    "import { image } from '@kit.ImageKit';",
    "import { pasteboard } from '@kit.BasicServicesKit';",
    "import type { BusinessError } from '@kit.BasicServicesKit';",
    "import type { common } from '@kit.AbilityKit';",
    "import { writeExport } from './MobileSessionExport';",
    'MAX_SOURCE_BYTES: number = 16 * 1024 * 1024',
    'MAX_COPY_PIXELS: number = 12000000',
    'new util.Base64Helper().decode(parsed.payload)',
    'async function decodeImageSource(parsed: ImagePayload, current: () => boolean): Promise<DecodeOutcome>',
    'const shareName: string = safeFileName(name, outcome.mediaType);',
    'await share(shareName, outcome.bytes, (): boolean => stillCurrent(current))',
    'new picker.DocumentViewPicker(context)',
    'view.save({ newFileNames: [fileName] })',
    'writeExport(uris[0], bytes, (): boolean => stillCurrent(current))',
    'image.createImageSource(bytes)',
    'source.createPixelMap()',
    'pasteboard.createData(pasteboard.MIMETYPE_PIXELMAP, pixelMap)',
    'const options: pasteboard.PasteDataProperty = data.getProperty();',
    'options.shareOption = pasteboard.ShareOption.LOCALDEVICE;',
    'data.setProperty(options);',
    'await pasteboard.getSystemPasteboard().setData(data)',
    'err.code === 13900020',
    'pickerCancelled(err)',
    'backing instanceof ArrayBuffer',
    'decoded.byteOffset === 0',
    'await pixelMap.release()',
    'await source.release()',
    '/^[A-Za-z0-9+/]+={0,2}$/.test(payload)',
    'data:image/png;base64,',
    'data:image/jpeg;base64,',
    'data:image/gif;base64,',
    'data:image/webp;base64,',
    "'saved'", "'copied'", "'cancelled'", "'failed'", "'too-large'",
    'MAX_THUMBNAIL_SIDE: number = 256',
    'MAX_THUMBNAIL_BYTES: number = 24 * 1024',
    "mediaType === 'image/png'", "mediaType === 'image/jpeg'",
    "mediaType === 'image/gif'", "mediaType === 'image/webp'",
    "mediaType === 'png'", "mediaType === 'jpeg'",
    "mediaType === 'gif'", "mediaType === 'webp'",
    'Number.isSafeInteger(width)',
    'width * height > MAX_COPY_PIXELS',
    'desiredSize: desired',
    'image.createImagePacker()',
    'packer.packToData(pixelMap, packOptions)',
    "format: 'image/jpeg'",
    'bufferSize: MAX_THUMBNAIL_BYTES + 1',
    'needsPackProperties: false',
    'encoded.byteLength > MAX_THUMBNAIL_BYTES',
    'new util.Base64Helper().encodeToString(new Uint8Array(encoded))',
    "return 'data:image/jpeg;base64,' + base64;",
    'await packer.release()'
  ]) {
    assert.ok(text.includes(part), '图片操作实现缺少约定：' + part);
  }
  for (const part of ['console.', 'hilog', 'fetch(', 'http://', 'https://', 'WebSocket', 'requestPermissions',
    'preferences', 'writeFile', 'appendFile', 'fileIo', 'fs.', 'decodeSync', 'encodeToStringSync', 'setDataSync',
    'photoAccessHelper', 'persistPermission', 'unlink', 'mkdir', 'sendMessage', 'sendPrompt', 'upload',
    'createPixelMap({', 'data.localOnly', 'data.shareOption', 'ShareKit', 'systemShare',
    'shareService', 'wantAgent']) {
    assert.ok(!text.includes(part), '禁止日志/网络/持久化/改权限/缩放解码：' + part);
  }
  assert.ok(!/\bany\b|\bunknown\b| as [A-Za-z]/.test(text), '遵守 ArkTS 严格子集，禁止 any/unknown/as');
  assert.ok(!/\b(?:const|let)\s*[{[]/.test(text), '禁止解构赋值');
  const thumbStart = text.indexOf('export async function workspaceImageThumbnail(');
  assert.ok(thumbStart > 0, '缺少缩略图导出实现');
  const actionText = text.slice(0, thumbStart);
  assert.ok(!actionText.includes('desiredSize') && !actionText.includes('createImagePacker'),
    '复制/保存路径不得缩放解码或转码');
  const shareStart = text.indexOf('export async function shareImageSource(');
  assert.ok(shareStart > 0 && shareStart < thumbStart, 'shareImageSource 必须位于缩略图之前');
  const shareText = text.slice(shareStart, thumbStart);
  assert.ok(shareText.includes('decodeImageSource(parsed, current)'), '分享必须复用共享解析/解码');
  assert.ok(!shareText.includes('encodeToString') && !shareText.includes('createImagePacker') &&
    !shareText.includes('createPixelMap'), '分享必须使用原始字节，不得转码或重解码');
  assert.ok(!shareText.includes('container') && !shareText.includes('context'), '分享不依赖上下文');
  const runStart = text.indexOf('export async function runImageAction(');
  assert.ok(runStart > 0 && text.slice(runStart, shareStart).includes('decodeImageSource(parsed, current)'),
    'runImageAction 必须复用共享解析/解码');
  const finallyAt = text.indexOf('} finally {');
  assert.ok(finallyAt > 0, '相册复制必须使用 finally 释放资源');
  const tail = text.slice(finallyAt, thumbStart);
  assert.ok(tail.includes('await pixelMap.release()') && tail.includes('await source.release()'),
    'finally 必须释放 PixelMap 与 ImageSource');
  assert.ok(tail.indexOf('await pixelMap.release()') < tail.indexOf('await source.release()'),
    '先释放 PixelMap 再释放 ImageSource');
  const thumbText = text.slice(thumbStart);
  assert.ok(!thumbText.includes('current') && !thumbText.includes('context') && !thumbText.includes('writeExport('),
    '缩略图不得依赖上下文、会话状态或文件写入');
  const thumbFinally = thumbText.indexOf('} finally {');
  assert.ok(thumbFinally > 0, '缩略图必须使用 finally 释放资源');
  const thumbTail = thumbText.slice(thumbFinally);
  const thumbMapRelease = thumbTail.indexOf('await pixelMap.release()');
  const thumbPackerRelease = thumbTail.indexOf('await packer.release()');
  const thumbSourceRelease = thumbTail.indexOf('await source.release()');
  assert.ok(thumbMapRelease >= 0 && thumbPackerRelease > thumbMapRelease &&
    thumbSourceRelease > thumbPackerRelease, '缩略图 finally 必须依次释放 PixelMap、ImagePacker 与 ImageSource');
  assert.ok(thumbTail.indexOf('await packer.release()') === thumbTail.lastIndexOf('await packer.release()'),
    'ImagePacker 不得重复释放');
}

function compile(text) {
  const code = text.replace(/^import\s[^\n]*\n/gm, '').replace(/^export\s+/gm, '');
  return stripTypeScriptTypes(code + '\n({ runImageAction, workspaceImageThumbnail, shareImageSource });', { mode: 'transform' });
}

function fixture(js, options = {}) {
  const state = {
    current: options.current === undefined ? true : options.current,
    currentThrows: options.currentThrows === true,
    currentCalls: 0,
    decodeCalls: 0,
    decodePayloads: [],
    decodedBuffers: [],
    encodeCalls: 0,
    encodedBuffers: [],
    pickerContexts: [],
    picks: [],
    uris: ['content://picker/target'],
    writes: [],
    sourceBuffers: [],
    sourceBufferRefs: [],
    createImageSourceCalls: 0,
    createPixelMapCalls: 0,
    pixelMapArgs: [],
    decodeOptions: [],
    sources: [],
    maps: [],
    createImagePackerCalls: 0,
    packCalls: 0,
    packOptions: [],
    packers: [],
    releasedSources: 0,
    releasedMaps: 0,
    releasedPackers: 0,
    pasteboardData: [],
    pasteboardProperties: [],
    getPropertyCalls: 0,
    setPropertyCalls: 0,
    setPropertyArgs: [],
    pasteboardSets: [],
    order: [],
    fault: options.fault || '',
    flipAt: options.flipAt || '',
    imageWidth: options.imageWidth === undefined ? 2 : options.imageWidth,
    imageHeight: options.imageHeight === undefined ? 2 : options.imageHeight,
    pixelWidth: options.pixelWidth === undefined ? options.imageWidth ?? 2 : options.pixelWidth,
    pixelHeight: options.pixelHeight === undefined ? options.imageHeight ?? 2 : options.pixelHeight,
    decodedWidth: options.decodedWidth,
    decodedHeight: options.decodedHeight
  };
  const context = { label: 'local-host-context' };
  const util = {
    Base64Helper: class {
      async decode(payload) {
        state.decodeCalls++;
        state.decodePayloads.push(payload);
        if (state.flipAt === 'decode') state.current = false;
        if (state.fault === 'decode') throw new Error('synthetic decode failure');
        if (state.fault === 'decode-wrong') return new Uint8Array(1);
        if (state.fault === 'decode-empty') return new Uint8Array(0);
        const decoded = new Uint8Array(Buffer.from(payload, 'base64'));
        state.decodedBuffers.push(decoded.buffer);
        if (state.fault === 'decode-slice') {
          const backing = new ArrayBuffer(decoded.byteLength + 8);
          new Uint8Array(backing).set(decoded, 3);
          return new Uint8Array(backing, 3, decoded.byteLength);
        }
        return decoded;
      }
      async encodeToString(bytes) {
        state.encodeCalls++;
        state.encodedBuffers.push(new Uint8Array(bytes));
        if (state.fault === 'encode') throw new Error('synthetic encode failure');
        if (state.fault === 'encode-empty') return '';
        if (state.fault === 'encode-null') return undefined;
        return Buffer.from(bytes).toString('base64');
      }
    }
  };
  class DocumentViewPicker {
    constructor(ctx) {
      state.pickerContexts.push(ctx);
      if (state.fault === 'picker-ctor') throw new Error('synthetic constructor failure');
    }
    async save(option) {
      state.picks.push(JSON.parse(JSON.stringify(option)));
      if (state.flipAt === 'picker') state.current = false;
      if (state.fault === 'picker') throw new Error('synthetic picker failure');
      if (state.fault === 'picker-error-code') throw { code: 13900001, message: 'synthetic service error' };
      if (state.fault === 'picker-cancel-code') throw { code: 13900020, message: 'User cancelled' };
      if (state.fault === 'picker-cancel-code0') throw { code: 0, message: '' };
      if (state.fault === 'picker-cancel-message') throw { code: 13900099, message: 'user cancel' };
      if (state.fault === 'picker-undefined') return undefined;
      return state.uris.slice();
    }
  }
  const image = {
    createImageSource(buf) {
      state.createImageSourceCalls++;
      state.sourceBuffers.push(new Uint8Array(buf));
      state.sourceBufferRefs.push(buf);
      if (state.fault === 'createImageSource') throw new Error('synthetic source failure');
      if (state.fault === 'createImageSource-null') return undefined;
      const sourceHandle = {
        async getImageInfo() {
          if (state.flipAt === 'sourceInfo') state.current = false;
          if (state.fault === 'sourceInfo') throw new Error('synthetic info failure');
          return { size: { width: state.imageWidth, height: state.imageHeight } };
        },
        async createPixelMap(...args) {
          state.createPixelMapCalls++;
          state.pixelMapArgs.push(args.length);
          const options = args.length > 0 ? args[0] : undefined;
          state.decodeOptions.push(options);
          const desiredSize = options && options.desiredSize !== undefined ? options.desiredSize : undefined;
          if (state.flipAt === 'createPixelMap') state.current = false;
          if (state.fault === 'createPixelMap') throw new Error('synthetic decode failure');
          if (state.fault === 'createPixelMap-null') return undefined;
          const map = {
            async getImageInfo() {
              if (state.flipAt === 'pixelInfo') state.current = false;
              if (state.fault === 'pixelInfo') throw new Error('synthetic pixel info failure');
              if (state.decodedWidth !== undefined || state.decodedHeight !== undefined) {
                return { size: { width: state.decodedWidth ?? state.pixelWidth,
                  height: state.decodedHeight ?? state.pixelHeight } };
              }
              if (desiredSize !== undefined) {
                return { size: { width: desiredSize.width, height: desiredSize.height } };
              }
              return { size: { width: state.pixelWidth, height: state.pixelHeight } };
            },
            async release() {
              state.releasedMaps++;
              state.order.push('release-map');
              if (state.fault === 'releaseMap') throw new Error('synthetic map release failure');
            }
          };
          state.maps.push(map);
          return map;
        },
        async release() {
          state.releasedSources++;
          state.order.push('release-source');
          if (state.fault === 'releaseSource') throw new Error('synthetic source release failure');
        }
      };
      state.sources.push(sourceHandle);
      return sourceHandle;
    },
    createImagePacker() {
      state.createImagePackerCalls++;
      if (state.fault === 'createImagePacker') throw new Error('synthetic packer failure');
      if (state.fault === 'createImagePacker-null') return undefined;
      const packerHandle = {
        async packToData(map, options) {
          state.packCalls++;
          state.packOptions.push(JSON.parse(JSON.stringify(options)));
          if (state.fault === 'pack') throw new Error('synthetic pack failure');
          if (state.fault === 'pack-oversize') return new ArrayBuffer(THUMBNAIL_MAX_BYTES + 1);
          if (state.fault === 'pack-empty') return new ArrayBuffer(0);
          if (state.fault === 'pack-null') return undefined;
          if (state.fault === 'pack-bad-type') return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
          if (state.fault === 'pack-limit') return new ArrayBuffer(THUMBNAIL_MAX_BYTES);
          return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]).buffer;
        },
        async release() {
          state.releasedPackers++;
          state.order.push('release-packer');
          if (state.fault === 'releasePacker') throw new Error('synthetic packer release failure');
        }
      };
      state.packers.push(packerHandle);
      return packerHandle;
    }
  };
  const pasteboard = {
    MIMETYPE_PIXELMAP: 'pixelMap',
    ShareOption: { LOCALDEVICE: 1, CROSSDEVICE: 2 },
    createData(mimeType, value) {
      if (state.fault === 'createData') throw new Error('synthetic createData failure');
      const property = { localOnly: false, shareOption: 2 };
      const data = {
        mimeType,
        value,
        getProperty() {
          state.getPropertyCalls++;
          if (state.fault === 'getProperty') throw new Error('synthetic getProperty failure');
          // 返回副本，确保实现必须 setProperty 回写才能生效，贴近真实 PasteData API。
          return { localOnly: property.localOnly, shareOption: property.shareOption };
        },
        setProperty(next) {
          state.setPropertyCalls++;
          state.setPropertyArgs.push(next);
          if (state.fault === 'setProperty') throw new Error('synthetic setProperty failure');
          if (!next || typeof next !== 'object') throw new Error('synthetic invalid property');
          property.localOnly = next.localOnly;
          property.shareOption = next.shareOption;
        }
      };
      state.pasteboardData.push(data);
      state.pasteboardProperties.push(property);
      return data;
    },
    getSystemPasteboard() {
      return {
        async setData(data) {
          state.pasteboardSets.push(data);
          state.order.push('set-data');
          if (state.flipAt === 'pasteboard') state.current = false;
          if (state.fault === 'setData') throw new Error('synthetic clipboard failure');
        }
      };
    }
  };
  async function writeExport(uri, bytes, current) {
    const entry = {
      uri,
      buffer: bytes,
      bytes: new Uint8Array(bytes),
      currentAtCall: current(),
      startedCurrent: state.current
    };
    state.writes.push(entry);
    state.order.push('write');
    if (state.flipAt === 'write') state.current = false;
    if (state.fault === 'write') throw new Error('synthetic write failure');
    if (state.fault === 'write-cancel-code') throw { code: 13900020, message: 'User cancelled' };
    if (state.fault === 'write-code0') throw { code: 0, message: '' };
    if (state.fault === 'write-false') return false;
    if (state.fault === 'write-short') {
      entry.bytes = entry.bytes.subarray(0, Math.max(0, entry.bytes.length - 1));
      return false;
    }
    return current() === true && uri.startsWith('content://') && bytes.byteLength > 0;
  }
  const api = runInNewContext(js, {
    util, picker: { DocumentViewPicker }, image, pasteboard, writeExport,
    Buffer, ArrayBuffer, Uint8Array, Promise, Math, Number, String, RegExp, Object
  });
  const current = () => {
    state.currentCalls++;
    if (state.currentThrows) throw new Error('synthetic current failure');
    return state.current;
  };
  return { api, state, context, current };
}

async function verifyBehavior(js) {
  // 1) 非法动作、非法 data URL、空源、跨协议与非允许媒体类型：不解码、不开保存框、不写剪贴板。
  {
    const env = fixture(js);
    for (const action of ['', 'delete', 'SAVE', 'copy ', null, 7]) {
      assert.equal(await env.api.runImageAction(action, PNG_SRC, 'a.png', env.context, env.current), 'failed',
        '非法动作必须失败：' + String(action));
    }
    const invalidSources = [
      '', 'https://example.invalid/a.png', 'data:image/png;base64,', 'data:image/png;base64,!!!!',
      'data:image/png;base64,A===', 'data:image/png;base64,AAA', 'data:image/png;base64,AAAA=',
      'data:image/png;base64,AA=A', 'data:image/svg+xml;base64,AAAA',
      'data:image/png;charset=utf-8;base64,AAAA', 'data:image/PNG;base64,AAAA',
      'data:image/bmp;base64,AAAA', ' data:image/png;base64,AAAA', 'data:image/png;base64,AAAA\n'
    ];
    for (const bad of invalidSources) {
      assert.equal(await env.api.runImageAction('save', bad, 'a.png', env.context, env.current), 'failed',
        '非法数据必须失败：' + JSON.stringify(bad));
      assert.equal(await env.api.runImageAction('copy', bad, 'a.png', env.context, env.current), 'failed',
        '非法数据复制必须失败：' + JSON.stringify(bad));
    }
    assert.equal(env.state.decodeCalls, 0, '非法输入不得调用 Base64 解码');
    assert.equal(env.state.pickerContexts.length, 0, '非法输入不得拉起系统保存框');
    assert.equal(env.state.createImageSourceCalls, 0, '非法输入不得创建 ImageSource');
    assert.equal(env.state.pasteboardSets.length, 0, '非法输入不得写剪贴板');
  }

  // 2) 合法媒体类型、安全原文件名、后缀修正、逐字节保存原件。
  {
    const names = [
      ['png', 'photo.png', 'photo.png'],
      ['png', '../../evil.exe', 'evil.png'],
      ['png', 'C:\\Windows\\System32\\photo.jpg', 'photo.png'],
      ['png', 'a/b\\c.PNG', 'c.PNG'],
      ['png', '..\\..\\evil.exe', 'evil.png'],
      ['png', '   ...   ', 'image.png'],
      ['png', '.hidden.webp', 'hidden.png'],
      ['png', 'CON.png', '_CON.png'],
      ['png', 'aux', '_aux.png'],
      ['png', 'evil\u0000.png', 'evil_.png'],
      ['png', 'a\u0001b.png', 'a_b.png'],
      ['png', 'evil.png ', 'evil.png'],
      ['png', 'a/b/../c.png', 'c.png'],
      ['png', 'photo.tar.gz', 'photo.tar.png'],
      ['jpeg', 'photo.JPG', 'photo.JPG'],
      ['jpeg', 'photo.bin', 'photo.jpeg'],
      ['gif', '../../x', 'x.gif'],
      ['webp', 'a/b\\c.png', 'c.webp'],
      ['webp', 'photo.WEBP', 'photo.WEBP']
    ];
    for (const [media, input, expected] of names) {
      const env = fixture(js);
      const prefix = MEDIA_CASES.find((entry) => entry[0].includes('/' + media + ';'))[0];
      const src = prefix + (media === 'png' ? PNG_SRC.slice('data:image/png;base64,'.length) : 'AAAA');
      const result = await env.api.runImageAction('save', src, input, env.context, env.current);
      assert.equal(result, 'saved', media + ' 保存应成功：' + input);
      assert.deepEqual(env.state.picks, [{ newFileNames: [expected] }], '文件名安全化不符：' + input);
      assert.equal(env.state.pickerContexts.length, 1);
      assert.equal(env.state.pickerContexts[0], env.context, '必须使用本机 HostContext');
      assert.equal(env.state.writes.length, 1);
      assert.equal(env.state.writes[0].uri, 'content://picker/target');
      assert.equal(env.state.writes[0].buffer, env.state.decodedBuffers[0],
        '整段 ArrayBuffer 必须直接复用解码结果，避免大图二次复制');
      assert.deepEqual([...env.state.writes[0].bytes], [...Buffer.from(src.slice(prefix.length), 'base64')],
        '保存必须逐字节保持原件');
    }
    {
      const env = fixture(js, { fault: 'decode-slice' });
      assert.equal(await env.api.runImageAction('save', PNG_SRC, 'slice.png', env.context, env.current), 'saved');
      assert.notEqual(env.state.writes[0].buffer, env.state.decodedBuffers[0],
        '非整段 backing 需复制为独立 ArrayBuffer');
      assert.deepEqual([...env.state.writes[0].bytes], [...PNG_BYTES], '偏移切片复制后字节必须一致');
      const copyEnv = fixture(js, { fault: 'decode-slice' });
      assert.equal(await copyEnv.api.runImageAction('copy', PNG_SRC, 'slice.png', copyEnv.context,
        copyEnv.current), 'copied');
      assert.notEqual(copyEnv.state.sourceBufferRefs[0], copyEnv.state.decodedBuffers[0]);
      assert.deepEqual([...copyEnv.state.sourceBuffers[0]], [...PNG_BYTES], '切片复制后复制原像素字节一致');
    }
    // 长文件名按 UTF-8 截断到 255 字节内且保留后缀。
    for (const input of ['x'.repeat(400) + '.png', '图'.repeat(120) + '.png']) {
      const env = fixture(js);
      assert.equal(await env.api.runImageAction('save', PNG_SRC, input, env.context, env.current), 'saved');
      const savedName = env.state.picks[0].newFileNames[0];
      assert.ok(savedName.endsWith('.png'), '截断后需保留实际后缀');
      assert.ok(Buffer.byteLength(savedName, 'utf8') <= 255, '文件名 UTF-8 字节数需 <= 255');
      assert.ok(!savedName.includes('\uFFFD'), '不得截断代理对产生替换字符');
    }
  }

  // 3) 16MiB 上限：超过即 too-large 且不解码；恰好 16MiB 允许进入解码。
  {
    const over = fixture(js);
    assert.equal(await over.api.runImageAction('save', OVER_SOURCE, 'big.png', over.context, over.current),
      'too-large');
    assert.equal(await over.api.runImageAction('copy', OVER_SOURCE, 'big.png', over.context, over.current),
      'too-large');
    assert.equal(over.state.decodeCalls, 0, '超过 16MiB 不得解码');
    assert.equal(over.state.pickerContexts.length, 0);
    assert.equal(over.state.createImageSourceCalls, 0);
    const exact = fixture(js, { fault: 'decode-wrong' });
    assert.equal(await exact.api.runImageAction('save', EXACT_SOURCE, 'max.png', exact.context, exact.current),
      'failed', '恰好 16MiB 不得判为 too-large');
    assert.equal(exact.state.decodeCalls, 1, '恰好 16MiB 应进入解码');
  }

  // 4) 保存取消/异常/短写/current 失效：不谎报 saved，取消静默返回 cancelled。
  {
    const startStale = fixture(js, { current: false });
    assert.equal(await startStale.api.runImageAction('save', PNG_SRC, 'a.png', startStale.context,
      startStale.current), 'cancelled');
    assert.equal(startStale.state.decodeCalls, 0);
    const throwingCurrent = fixture(js, { currentThrows: true });
    assert.equal(await throwingCurrent.api.runImageAction('copy', PNG_SRC, 'a.png', throwingCurrent.context,
      throwingCurrent.current), 'cancelled');
    assert.equal(throwingCurrent.state.decodeCalls, 0);

    for (const [label, setup, fault] of [
      ['decode-error', {}, 'decode'],
      ['decode-empty', {}, 'decode-empty'],
      ['decode-wrong-size', {}, 'decode-wrong'],
      ['picker-ctor', {}, 'picker-ctor'],
      ['picker-error', {}, 'picker'],
      ['picker-error-code', {}, 'picker-error-code'],
      ['picker-undefined', {}, 'picker-undefined'],
      ['write-false', {}, 'write-false'],
      ['write-throw', {}, 'write'],
      ['write-cancel-code-must-fail', {}, 'write-cancel-code'],
      ['write-code0-must-fail', {}, 'write-code0']
    ]) {
      const env = fixture(js, { fault });
      const result = await env.api.runImageAction('save', PNG_SRC, 'a.png', env.context, env.current);
      assert.equal(result, 'failed', label + ' 必须返回 failed');
    }
    for (const fault of ['picker-cancel-code', 'picker-cancel-code0', 'picker-cancel-message']) {
      const env = fixture(js, { fault });
      assert.equal(await env.api.runImageAction('save', PNG_SRC, 'a.png', env.context, env.current), 'cancelled',
        fault + ' 用户取消 picker 必须静默返回 cancelled');
      assert.equal(env.state.pickerContexts.length, 1);
      assert.equal(env.state.writes.length, 0, fault + ' 取消保存不得写入');
      assert.equal(env.state.pasteboardSets.length, 0);
    }
    {
      const env = fixture(js);
      env.state.uris = [];
      assert.equal(await env.api.runImageAction('save', PNG_SRC, 'a.png', env.context, env.current), 'cancelled',
        '用户取消保存框必须返回 cancelled');
      assert.equal(env.state.writes.length, 0, '取消保存不得写入');
    }
    for (const uris of [['content://a', 'content://b'], [''], ['content://a', '']]) {
      const env = fixture(js);
      env.state.uris = uris;
      assert.equal(await env.api.runImageAction('save', PNG_SRC, 'a.png', env.context, env.current), 'failed',
        '异常多目标/空 URI 必须失败');
      assert.equal(env.state.writes.length, 0);
    }
    {
      const env = fixture(js);
      assert.equal(await env.api.runImageAction('save', PNG_SRC, 'a.png', null, env.current), 'failed',
        '缺少 HostContext 必须失败');
      assert.equal(env.state.decodeCalls, 0);
    }
    // current 在解码、保存框、写入期间失效：均返回 cancelled，不报成功。
    for (const stage of ['decode', 'picker', 'write']) {
      const env = fixture(js, { flipAt: stage });
      const result = await env.api.runImageAction('save', PNG_SRC, 'a.png', env.context, env.current);
      assert.equal(result, 'cancelled', stage + ' 期间跨会话/关闭必须返回 cancelled');
      if (stage === 'decode') assert.equal(env.state.pickerContexts.length, 0, '解码后失效不得打开保存框');
      if (stage === 'picker') assert.equal(env.state.writes.length, 0, '保存框返回后失效不得写入');
    }
    {
      const env = fixture(js, { fault: 'write-short' });
      assert.equal(await env.api.runImageAction('save', PNG_SRC, 'a.png', env.context, env.current), 'failed',
        '写入不完整不得报 saved');
    }
  }

  // 5) 复制成功：原像素 PixelMap、仅本机 pasteboard、按序释放。
  {
    const env = fixture(js);
    assert.equal(await env.api.runImageAction('copy', PNG_SRC, 'photo.png', env.context, env.current), 'copied');
    assert.equal(env.state.createImageSourceCalls, 1);
    assert.equal(env.state.sourceBufferRefs[0], env.state.decodedBuffers[0],
      '复制必须直接复用解码后的原 ArrayBuffer');
    assert.deepEqual([...env.state.sourceBuffers[0]], [...PNG_BYTES], 'ImageSource 必须使用解码后的原字节');
    assert.equal(env.state.createPixelMapCalls, 1);
    assert.equal(env.state.pixelMapArgs[0], 0, 'createPixelMap 不得传入缩放参数');
    assert.equal(env.state.pasteboardData.length, 1);
    assert.equal(env.state.getPropertyCalls, 1, '必须通过 PasteData.getProperty 读取属性');
    assert.equal(env.state.setPropertyCalls, 1, '必须通过 PasteData.setProperty 回写属性');
    const data = env.state.pasteboardData[0];
    assert.equal(data.mimeType, 'pixelMap');
    assert.equal(data.value, env.state.maps[0], '剪贴板必须接收原 PixelMap');
    const property = env.state.pasteboardProperties[0];
    assert.equal(property.shareOption, 1, '粘贴板属性 shareOption 必须经 setProperty 设为 LOCALDEVICE');
    assert.equal(env.state.setPropertyArgs[0].shareOption, 1, 'setProperty 入参必须为 LOCALDEVICE');
    assert.equal(env.state.pasteboardSets.length, 1);
    assert.equal(env.state.pasteboardSets[0], data);
    assert.equal(env.state.releasedMaps, 1, 'PixelMap 必须释放一次');
    assert.equal(env.state.releasedSources, 1, 'ImageSource 必须释放一次');
    assert.deepEqual(env.state.order, ['set-data', 'release-map', 'release-source'],
      '必须写入剪贴板后再释放 PixelMap 与 ImageSource');
  }

  // 6) 12MP 限制：源尺寸与原像素尺寸均检查；超限不通知剪贴板且释放资源。
  {
    const edge = fixture(js, { imageWidth: 4000, imageHeight: 3000 });
    assert.equal(await edge.api.runImageAction('copy', PNG_SRC, 'edge.png', edge.context, edge.current),
      'copied', '恰好 12MP 应允许复制');
    assert.equal(edge.state.releasedMaps, 1);
    assert.equal(edge.state.releasedSources, 1);

    const overInfo = fixture(js, { imageWidth: 4001, imageHeight: 3000 });
    assert.equal(await overInfo.api.runImageAction('copy', PNG_SRC, 'big.png', overInfo.context,
      overInfo.current), 'too-large');
    assert.equal(overInfo.state.createPixelMapCalls, 0, '超限不得创建 PixelMap');
    assert.equal(overInfo.state.pasteboardData.length, 0);
    assert.equal(overInfo.state.releasedSources, 1, '超限必须释放 ImageSource');
    assert.equal(overInfo.state.releasedMaps, 0);

    const overPixel = fixture(js, { imageWidth: 4000, imageHeight: 3000, pixelWidth: 4001, pixelHeight: 3000 });
    assert.equal(await overPixel.api.runImageAction('copy', PNG_SRC, 'big.png', overPixel.context,
      overPixel.current), 'too-large');
    assert.equal(overPixel.state.pasteboardData.length, 0);
    assert.equal(overPixel.state.releasedMaps, 1);
    assert.equal(overPixel.state.releasedSources, 1);

    for (const size of [[0, 2], [2, 0], [-1, 2]]) {
      const bad = fixture(js, { imageWidth: size[0], imageHeight: size[1] });
      assert.equal(await bad.api.runImageAction('copy', PNG_SRC, 'bad.png', bad.context, bad.current), 'failed');
      assert.equal(bad.state.releasedSources, 1);
    }
  }

  // 7) 复制异常与释放：失败不谎报 copied，异常路径也必须释放已创建资源。
  {
    for (const [label, fault, mapsExpected, setsExpected] of [
      ['createImageSource', 'createImageSource', 0, 0],
      ['createImageSource-null', 'createImageSource-null', 0, 0],
      ['sourceInfo', 'sourceInfo', 0, 0],
      ['createPixelMap', 'createPixelMap', 0, 0],
      ['createPixelMap-null', 'createPixelMap-null', 0, 0],
      ['pixelInfo', 'pixelInfo', 1, 0],
      ['createData', 'createData', 1, 0],
      ['getProperty', 'getProperty', 1, 0],
      ['setProperty', 'setProperty', 1, 0],
      ['setData', 'setData', 1, 1]
    ]) {
      const env = fixture(js, { fault });
      const result = await env.api.runImageAction('copy', PNG_SRC, 'a.png', env.context, env.current);
      assert.equal(result, 'failed', label + ' 的复制失败必须返回 failed');
      assert.equal(env.state.releasedMaps, mapsExpected, label + ' 的 PixelMap 释放次数不符');
      const sourcesExpected = fault === 'createImageSource' || fault === 'createImageSource-null' ? 0 : 1;
      assert.equal(env.state.releasedSources, sourcesExpected, label + ' 的 ImageSource 释放次数不符');
      assert.equal(env.state.pasteboardSets.length, setsExpected, label + ' 剪贴板写入次数不符');
    }
    for (const fault of ['releaseMap', 'releaseSource', 'releaseMap-source-throw']) {
      const env = fixture(js, { fault: fault === 'releaseMap-source-throw' ? 'releaseMap' : fault });
      if (fault === 'releaseMap-source-throw') env.state.fault = 'releaseMap';
      assert.equal(await env.api.runImageAction('copy', PNG_SRC, 'a.png', env.context, env.current), 'copied',
        '释放异常不得覆盖已完成结果');
      assert.equal(env.state.releasedMaps, 1);
      assert.equal(env.state.releasedSources, 1, '首个释放抛错时仍需继续释放另一资源');
    }
  }

  // 8) 复制各异步边界 current 失效：返回 cancelled，资源全部释放且不残留 busy 结果。
  {
    for (const stage of ['sourceInfo', 'createPixelMap', 'pixelInfo', 'pasteboard']) {
      const env = fixture(js, { flipAt: stage });
      const result = await env.api.runImageAction('copy', PNG_SRC, 'a.png', env.context, env.current);
      assert.equal(result, 'cancelled', stage + ' 期间跨会话/关闭必须返回 cancelled');
      if (stage === 'sourceInfo') {
        assert.equal(env.state.createPixelMapCalls, 0);
        assert.equal(env.state.releasedMaps, 0);
        assert.equal(env.state.pasteboardSets.length, 0);
      } else if (stage === 'createPixelMap') {
        assert.equal(env.state.releasedMaps, 1);
        assert.equal(env.state.pasteboardSets.length, 0);
      } else if (stage === 'pixelInfo') {
        assert.equal(env.state.releasedMaps, 1);
        assert.equal(env.state.pasteboardSets.length, 0);
      } else {
        assert.equal(env.state.releasedMaps, 1);
        assert.equal(env.state.pasteboardSets.length, 1);
      }
      assert.equal(env.state.releasedSources, 1, stage + ' 后必须释放 ImageSource');
    }
  }

  await verifyThumbnail(js);
}

async function verifyThumbnail(js) {
  const RAW = PNG_BYTES.toString('base64');
  const PACKED = [0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9];
  const expectedUrl = 'data:image/jpeg;base64,' + Buffer.from(PACKED).toString('base64');
  const rawOver = 'A'.repeat(5592405 * 4) + 'ABC=';
  const rawExact = 'A'.repeat(5592405 * 4) + 'AB==';

  // 1) 四种允许 MIME 生成 JPEG data URL，逐字节使用原图，释放全部资源且不触达其它能力。
  for (const media of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
    const env = fixture(js);
    const result = await env.api.workspaceImageThumbnail(RAW, media);
    assert.equal(result, expectedUrl, media + ' 应返回 JPEG data URL');
    assert.equal(env.state.decodeCalls, 1);
    assert.equal(env.state.decodePayloads[0], RAW, '只解码纯 base64 原文');
    assert.equal(env.state.createImageSourceCalls, 1);
    assert.deepEqual([...env.state.sourceBuffers[0]], [...PNG_BYTES], 'ImageSource 接收原始解码字节');
    assert.equal(env.state.createPixelMapCalls, 1);
    assert.equal(env.state.pixelMapArgs[0], 1, '缩略图解码必须传入解码选项');
    const decodeOptions = JSON.parse(JSON.stringify(env.state.decodeOptions[0]));
    assert.deepEqual(decodeOptions, { desiredSize: { width: 2, height: 2 } },
      '小图保持原尺寸且仅设置 desiredSize');
    assert.equal(env.state.createImagePackerCalls, 1);
    assert.deepEqual(env.state.packOptions[0], {
      format: 'image/jpeg', quality: 80, bufferSize: THUMBNAIL_MAX_BYTES + 1, needsPackProperties: false
    });
    assert.equal(env.state.encodeCalls, 1);
    assert.deepEqual([...env.state.encodedBuffers[0]], [...Buffer.from(PACKED)], '编码输入必须是 JPEG 输出字节');
    assert.equal(env.state.pickerContexts.length, 0, '缩略图不得拉起保存框');
    assert.equal(env.state.writes.length, 0, '缩略图不得写文件');
    assert.equal(env.state.pasteboardSets.length, 0, '缩略图不得写剪贴板');
    assert.equal(env.state.pasteboardData.length, 0);
    assert.equal(env.state.releasedMaps, 1, '必须释放 PixelMap');
    assert.equal(env.state.releasedPackers, 1, '必须释放 ImagePacker');
    assert.equal(env.state.releasedSources, 1, '必须释放 ImageSource');
    assert.deepEqual(env.state.order, ['release-map', 'release-packer', 'release-source']);
  }

  // 2) 非法 MIME、带 data 前缀、非法 base64 与超过 16MiB：不进入解码与 ImageKit。
  for (const bad of ['', 'data:image/png;base64,' + RAW, RAW + '\n', '!!!!', 'AAA', 'A===',
    'AAAA=', 'AA=A', '====', ' ' + RAW, RAW.substring(0, RAW.length - 1)]) {
    const env = fixture(js);
    assert.equal(await env.api.workspaceImageThumbnail(bad, 'image/png'), '',
      '非法数据必须返回空串：' + JSON.stringify(bad));
    assert.equal(env.state.decodeCalls, 0, '非法数据不得解码');
    assert.equal(env.state.createImageSourceCalls, 0);
    assert.equal(env.state.createImagePackerCalls, 0);
  }
  for (const media of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'png', 'jpeg', 'gif', 'webp']) {
    const env = fixture(js);
    assert.equal(await env.api.workspaceImageThumbnail(RAW, media), expectedUrl, media + ' 应识别为允许格式');
    assert.equal(env.state.releasedMaps, 1);
    assert.equal(env.state.releasedPackers, 1);
    assert.equal(env.state.releasedSources, 1);
  }
  for (const media of ['', 'image/bmp', 'image/svg+xml', 'image/jpg', 'image/PNG', 'image/png;base64',
    'text/plain', 'bmp', 'jpg', null, undefined]) {
    const env = fixture(js);
    assert.equal(await env.api.workspaceImageThumbnail(RAW, media), '',
      '非法 MIME 必须返回空串：' + String(media));
    assert.equal(env.state.decodeCalls, 0, '非法 MIME 不得解码');
    assert.equal(env.state.createImageSourceCalls, 0);
  }
  {
    const env = fixture(js);
    assert.equal(await env.api.workspaceImageThumbnail(null, 'image/png'), '', '空数据必须返回空串');
    assert.equal(env.state.decodeCalls, 0);
    const over = fixture(js);
    assert.equal(await over.api.workspaceImageThumbnail(rawOver, 'image/png'), '');
    assert.equal(over.state.decodeCalls, 0, '超过 16MiB 不得解码');
    const exact = fixture(js, { fault: 'decode-wrong' });
    assert.equal(await exact.api.workspaceImageThumbnail(rawExact, 'image/png'), '');
    assert.equal(exact.state.decodeCalls, 1, '恰好 16MiB 允许进入解码');
  }
  for (const fault of ['decode', 'decode-empty', 'decode-wrong']) {
    const env = fixture(js, { fault });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), '', fault + ' 必须返回空串');
    assert.equal(env.state.createImageSourceCalls, 0);
    assert.equal(env.state.createImagePackerCalls, 0);
  }
  {
    const env = fixture(js, { fault: 'decode-slice' });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), expectedUrl);
    assert.deepEqual([...env.state.sourceBuffers[0]], [...PNG_BYTES], '偏移切片复制后字节必须一致');
    assert.equal(env.state.releasedMaps, 1);
    assert.equal(env.state.releasedPackers, 1);
    assert.equal(env.state.releasedSources, 1);
  }

  // 3) 宽高比不变、最长边不超过 256、小图不放大；源尺寸与解码尺寸超限拒绝。
  for (const [w, h, ew, eh] of [[800, 400, 256, 128], [300, 600, 128, 256], [100, 50, 100, 50],
    [4000, 3000, 256, 192], [1, 1000, 1, 256]]) {
    const env = fixture(js, { imageWidth: w, imageHeight: h });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), expectedUrl, w + 'x' + h + ' 应生成缩略图');
    const options = JSON.parse(JSON.stringify(env.state.decodeOptions[0]));
    assert.deepEqual([options.desiredSize.width, options.desiredSize.height], [ew, eh],
      w + 'x' + h + ' 必须保持宽高比且限制最长边');
    assert.ok(options.desiredSize.width * options.desiredSize.height <= 12 * 1024 * 1024);
    assert.equal(env.state.releasedMaps, 1);
    assert.equal(env.state.releasedPackers, 1);
    assert.equal(env.state.releasedSources, 1);
  }
  for (const size of [[4001, 3000], [0, 2], [2, 0], [-1, 2], [NaN, 2], [2, Infinity]]) {
    const env = fixture(js, { imageWidth: size[0], imageHeight: size[1] });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), '',
      '源尺寸非法或超过像素上限必须返回空串');
    assert.equal(env.state.createPixelMapCalls, 0, '超限不得创建 PixelMap');
    assert.equal(env.state.createImagePackerCalls, 0);
    assert.equal(env.state.releasedSources, 1, '源超限仍须释放 ImageSource');
  }
  for (const size of [[257, 10], [10, 257], [257, 257], [0, 10], [10, 0], [-1, 10]]) {
    const env = fixture(js, { decodedWidth: size[0], decodedHeight: size[1] });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), '',
      '实际解码尺寸超限或非法必须返回空串');
    assert.equal(env.state.packCalls, 0, '解码尺寸超限不得编码');
    assert.equal(env.state.releasedMaps, 1);
    assert.equal(env.state.releasedPackers, 0);
    assert.equal(env.state.releasedSources, 1);
  }

  // 4) 编码与各阶段异常：返回空串并释放所有已创建资源。
  for (const [fault, maps, packers, sources] of [
    ['createImageSource', 0, 0, 0], ['createImageSource-null', 0, 0, 0], ['sourceInfo', 0, 0, 1],
    ['createPixelMap', 0, 0, 1], ['createPixelMap-null', 0, 0, 1], ['pixelInfo', 1, 0, 1],
    ['createImagePacker', 1, 0, 1], ['createImagePacker-null', 1, 0, 1], ['pack', 1, 1, 1],
    ['pack-oversize', 1, 1, 1], ['pack-empty', 1, 1, 1], ['pack-null', 1, 1, 1],
    ['pack-bad-type', 1, 1, 1], ['encode', 1, 1, 1], ['encode-empty', 1, 1, 1], ['encode-null', 1, 1, 1]
  ]) {
    const env = fixture(js, { fault });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), '', fault + ' 必须返回空串');
    assert.equal(env.state.releasedMaps, maps, fault + ' 的 PixelMap 释放次数不符');
    assert.equal(env.state.releasedPackers, packers, fault + ' 的 ImagePacker 释放次数不符');
    assert.equal(env.state.releasedSources, sources, fault + ' 的 ImageSource 释放次数不符');
    assert.equal(env.state.writes.length, 0);
    assert.equal(env.state.pasteboardSets.length, 0);
  }
  {
    const env = fixture(js, { fault: 'pack-limit' });
    const result = await env.api.workspaceImageThumbnail(RAW, 'image/png');
    assert.ok(result.startsWith('data:image/jpeg;base64,'), '恰好 24KiB 应允许返回');
    assert.equal(Buffer.from(result.slice('data:image/jpeg;base64,'.length), 'base64').length,
      THUMBNAIL_MAX_BYTES, '恰好 24KiB 输出必须完整保留');
  }
  for (const fault of ['releaseMap', 'releasePacker', 'releaseSource']) {
    const env = fixture(js, { fault });
    assert.equal(await env.api.workspaceImageThumbnail(RAW, 'image/png'), expectedUrl,
      '释放异常不得覆盖成功结果：' + fault);
    assert.equal(env.state.releasedMaps, 1, fault + ' 仍需释放 PixelMap');
    assert.equal(env.state.releasedPackers, 1, fault + ' 仍需释放 ImagePacker');
    assert.equal(env.state.releasedSources, 1, fault + ' 仍需释放 ImageSource');
  }
  {
    const env = fixture(js);
    await env.api.workspaceImageThumbnail(RAW, 'image/png');
    assert.deepEqual([...env.state.sourceBuffers[0]], [...PNG_BYTES], '缩略图不得改动原图字节');
    assert.equal(await env.api.runImageAction('copy', PNG_SRC, 'photo.png', env.context, env.current),
      'copied', '新增缩略图不得影响原复制动作');
  }
}

async function verifyShare(js) {
  const RAW_WEBP = 'UklGRg==';

  // 1) 正常分享：复用解析/解码，safeFileName 净化文件名，原始字节原样传递，不转码。
  {
    const env = fixture(js);
    let calls = 0;
    let gotName = '';
    let gotBytes = null;
    let gotCurrent = null;
    const result = await env.api.shareImageSource(PNG_SRC, '../../evil.exe', env.current,
      async (name, bytes, cur) => {
        calls++;
        gotName = name;
        gotBytes = bytes;
        gotCurrent = cur;
        return true;
      });
    assert.equal(result, true, '正常分享必须返回 true');
    assert.equal(calls, 1, '分享回调只应调用一次');
    assert.equal(gotName, 'evil.png', '分享文件名必须复用 safeFileName');
    assert.equal(gotBytes, env.state.decodedBuffers[0], '分享必须直接复用解码出的原始 ArrayBuffer');
    assert.deepEqual([...new Uint8Array(gotBytes)], [...PNG_BYTES], '分享字节必须为原图逐字节内容');
    assert.equal(env.state.decodeCalls, 1);
    assert.equal(env.state.decodePayloads[0], PNG_SRC.slice('data:image/png;base64,'.length));
    assert.equal(env.state.createImageSourceCalls, 0, '分享不得创建 ImageSource');
    assert.equal(env.state.createImagePackerCalls, 0, '分享不得转码');
    assert.equal(env.state.encodeCalls, 0);
    assert.equal(env.state.pickerContexts.length, 0);
    assert.equal(env.state.writes.length, 0);
    assert.equal(env.state.pasteboardData.length, 0);
    assert.equal(env.state.pasteboardSets.length, 0);
    assert.equal(gotCurrent(), true, '传入分享回调的 current 必须可调用');
  }
  for (const [media, prefix, input, expected] of [
    ['jpeg', 'data:image/jpeg;base64,', 'photo.JPG', 'photo.JPG'],
    ['jpeg', 'data:image/jpeg;base64,', 'photo.bin', 'photo.jpeg'],
    ['gif', 'data:image/gif;base64,', '../../x', 'x.gif'],
    ['webp', 'data:image/webp;base64,', 'a/b\\c.png', 'c.webp'],
    ['png', 'data:image/png;base64,', 'CON.png', '_CON.png'],
    ['png', 'data:image/png;base64,', '   ...   ', 'image.png']
  ]) {
    const env = fixture(js);
    let gotName = '';
    const payload = media === 'webp' ? RAW_WEBP : 'AAAA';
    const shared = await env.api.shareImageSource(prefix + payload, input, env.current,
      async (name, bytes) => {
        gotName = name;
        assert.deepEqual([...new Uint8Array(bytes)], [...Buffer.from(payload, 'base64')],
          media + ' 分享字节必须为解码后的原始内容');
        return true;
      });
    assert.equal(shared, true, media + ' 分享应成功');
    assert.equal(gotName, expected, '分享文件名净化不符：' + input);
    assert.equal(env.state.writes.length, 0);
    assert.equal(env.state.pasteboardSets.length, 0);
  }

  // 2) 拒绝：过期、非图片、无效数据、超过 16MiB、解码异常均返回 false 且绝不调用分享。
  {
    const stale = fixture(js, { current: false });
    let calls = 0;
    const result = await stale.api.shareImageSource(PNG_SRC, 'a.png', stale.current, async () => {
      calls++;
      return true;
    });
    assert.equal(result, false, '已过期必须返回 false');
    assert.equal(stale.state.decodeCalls, 0, '已过期不得解码');
    assert.equal(calls, 0, '已过期不得调用分享');

    const throwing = fixture(js, { currentThrows: true });
    assert.equal(await throwing.api.shareImageSource(PNG_SRC, 'a.png', throwing.current,
      async () => {
        calls++;
        return true;
      }), false, 'current 抛错必须返回 false');
    assert.equal(throwing.state.decodeCalls, 0);
    assert.equal(calls, 0);
  }
  {
    const invalid = [
      '', 'https://example.invalid/a.png', 'data:image/png;base64,', 'data:image/png;base64,!!!!',
      'data:image/png;base64,A===', 'data:image/png;base64,AAA', 'data:image/png;base64,AAAA=',
      'data:image/svg+xml;base64,AAAA', 'data:image/bmp;base64,AAAA', 'data:text/plain;base64,AAAA',
      ' data:image/png;base64,AAAA', 'data:image/png;base64,AAAA\n', null, undefined
    ];
    const env = fixture(js);
    let calls = 0;
    for (const bad of invalid) {
      assert.equal(await env.api.shareImageSource(bad, 'a.png', env.current, async () => {
        calls++;
        return true;
      }), false, '非图片/无效数据必须返回 false：' + JSON.stringify(bad));
    }
    assert.equal(env.state.decodeCalls, 0, '非图片/无效数据不得解码');
    assert.equal(calls, 0, '非图片/无效数据不得调用分享');
  }
  {
    const over = fixture(js);
    let calls = 0;
    assert.equal(await over.api.shareImageSource(OVER_SOURCE, 'big.png', over.current, async () => {
      calls++;
      return true;
    }), false, '超过 16MiB 必须返回 false');
    assert.equal(over.state.decodeCalls, 0, '超过 16MiB 不得解码');
    assert.equal(calls, 0, '超过 16MiB 不得调用分享');
    const exact = fixture(js, { fault: 'decode-wrong' });
    assert.equal(await exact.api.shareImageSource(EXACT_SOURCE, 'max.png', exact.current,
      async () => {
        calls++;
        return true;
      }), false, '恰好 16MiB 解码异常必须返回 false');
    assert.equal(exact.state.decodeCalls, 1, '恰好 16MiB 应进入解码');
    assert.equal(calls, 0);
  }
  for (const fault of ['decode', 'decode-empty', 'decode-wrong']) {
    const env = fixture(js, { fault });
    let calls = 0;
    assert.equal(await env.api.shareImageSource(PNG_SRC, 'a.png', env.current, async () => {
      calls++;
      return true;
    }), false, fault + ' 必须返回 false');
    assert.equal(calls, 0, fault + ' 不得调用分享');
  }
  {
    const env = fixture(js, { fault: 'decode-slice' });
    let gotBytes = null;
    assert.equal(await env.api.shareImageSource(PNG_SRC, 'slice.png', env.current,
      async (name, bytes) => {
        gotBytes = bytes;
        return true;
      }), true, '偏移切片仍应分享成功');
    assert.notEqual(gotBytes, env.state.decodedBuffers[0], '切片必须复制为独立 ArrayBuffer');
    assert.deepEqual([...new Uint8Array(gotBytes)], [...PNG_BYTES], '切片复制后字节必须一致');
  }

  // 3) 分享回调整体拒绝或抛错，以及迟到回调与过期窗口。
  {
    const env = fixture(js);
    assert.equal(await env.api.shareImageSource(PNG_SRC, 'a.png', env.current,
      async () => false), false, '分享回调返回 false 必须返回 false');
    const throwEnv = fixture(js);
    assert.equal(await throwEnv.api.shareImageSource(PNG_SRC, 'a.png', throwEnv.current,
      async () => {
        throw new Error('synthetic share failure');
      }), false, '分享回调抛错必须返回 false');
    assert.equal(throwEnv.state.decodeCalls, 1);
  }
  {
    const env = fixture(js, { flipAt: 'decode' });
    let calls = 0;
    assert.equal(await env.api.shareImageSource(PNG_SRC, 'a.png', env.current, async () => {
      calls++;
      return true;
    }), false, '解码期间过期必须返回 false');
    assert.equal(calls, 0, '解码后过期不得调用分享');
  }
  {
    const env = fixture(js);
    let late = null;
    let calls = 0;
    const result = await env.api.shareImageSource(PNG_SRC, 'a.png', env.current,
      async (name, bytes, cur) => {
        calls++;
        late = cur;
        assert.equal(cur(), true, '分享执行期间 current 仍为真');
        env.state.current = false;
        return true;
      });
    assert.equal(calls, 1);
    assert.equal(result, false, '分享异步期间过期即使回调成功也必须返回 false');
    assert.equal(typeof late, 'function', '分享回调必须获得 current 回调');
    assert.equal(late(), false, '迟到回调在过期后必须返回 false');
  }
  {
    const env = fixture(js);
    const startEnv = fixture(js);
    let late = null;
    assert.equal(await env.api.shareImageSource(PNG_SRC, 'a.png', env.current,
      async (name, bytes, cur) => {
        late = cur;
        return true;
      }), true, '正常分享应返回 true');
    env.state.current = false;
    assert.equal(late(), false, '迟到回调在会话结束后必须返回 false');
    const throwEnv = fixture(js);
    let lateThrow = null;
    assert.equal(await throwEnv.api.shareImageSource(PNG_SRC, 'a.png', throwEnv.current,
      async (name, bytes, cur) => {
        lateThrow = cur;
        return true;
      }), true, '正常分享应返回 true');
    throwEnv.state.currentThrows = true;
    assert.equal(lateThrow(), false, '迟到回调遇到 current 抛错必须安全返回 false');
    assert.equal(startEnv.state.decodeCalls, 0);
  }
}

verifyStatic(source);
const js = compile(source);
await verifyBehavior(js);
await verifyShare(js);

if (process.argv.includes('--self-test')) {
  const mutations = [
    ['16MiB 限制', 'if (parsed.byteLength > MAX_SOURCE_BYTES) {', 'if (false) {'],
    ['12MP 源尺寸限制', 'if (info.size.width * info.size.height > MAX_COPY_PIXELS) {', 'if (false) {'],
    ['12MP 原像素限制', 'if (decoded.size.width * decoded.size.height > MAX_COPY_PIXELS) {', 'if (false) {'],
    ['经由 getProperty 读取属性',
      'const options: pasteboard.PasteDataProperty = data.getProperty();',
      "const options: pasteboard.PasteDataProperty = { shareOption: 2, localOnly: false, additions: {}, mimeTypes: [], tag: '', timestamp: 0 };"],
    ['必须 setProperty 回写属性', 'data.setProperty(options);', ''],
    ['仅本机 shareOption', 'options.shareOption = pasteboard.ShareOption.LOCALDEVICE;',
      'options.shareOption = pasteboard.ShareOption.CROSSDEVICE;'],
    ['picker 取消静默', 'if (pickerCancelled(err)) {\n          return [];\n        }',
      'if (false) {\n          return [];\n        }'],
    ['picker 故障不得当取消', 'if (pickerCancelled(err)) {\n          return [];\n        }',
      'if (true) {\n          return [];\n        }'],
    ['大图复用原 ArrayBuffer',
      'if (backing instanceof ArrayBuffer && decoded.byteOffset === 0 && backing.byteLength === decoded.byteLength) {',
      'if (false) {'],
    ['保存失败不谎报', "return saved ? 'saved' : 'failed';", "return 'saved';"],
    ['取消不报错', "if (uris.length === 0) {\n      return 'cancelled';", "if (false) {\n      return 'cancelled';"],
    ['写入后校验当前性',
      "const saved: boolean = await writeExport(uris[0], bytes, (): boolean => stillCurrent(current));\n    if (!stillCurrent(current)) {\n      return 'cancelled';\n    }\n    return saved ? 'saved' : 'failed';",
      "const saved: boolean = await writeExport(uris[0], bytes, (): boolean => stillCurrent(current));\n    return saved ? 'saved' : 'failed';"],
    ['写入前校验当前性',
      "      });\n    if (!stillCurrent(current)) {\n      return 'cancelled';\n    }",
      "      });"],
    ['Base64 严格校验', 'if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {', 'if (false) {'],
    ['去路径', 'if (slash >= 0) {\n    value = value.substring(slash + 1);\n  }', 'if (false) {\n  }'],
    ['非法字符修正', "value = value.replace(/[<>:\"/\\\\|?*\\x00-\\x1f\\x7f]/g, '_');", 'value = value;'],
    ['保留名防护', 'if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$)/i.test(clean)) {', 'if (false) {'],
    ['解码长度核对', 'if (decoded.byteLength !== parsed.byteLength || decoded.byteLength <= 0) {',
      'if (decoded.byteLength <= 0) {'],
    ['上下文校验', "if (!context) {\n      return 'failed';\n    }", ''],
    ['释放 PixelMap', 'await pixelMap.release();', 'await Promise.resolve();'],
    ['释放 ImageSource', 'await source.release();', 'await Promise.resolve();'],
    ['当前性校验', "  try {\n    return current() === true;\n  } catch (_err) {\n    return false;\n  }",
      '  return true;'],
    ['禁止日志', 'const MAX_SOURCE_BYTES: number =', 'console.log(1);\nconst MAX_SOURCE_BYTES: number ='],
    ['缩略图 MIME 白名单', 'if (!thumbnailMediaAllowed(mediaType)) {', 'if (false) {'],
    ['缩略图 16MiB 限制', 'if (byteLength <= 0 || byteLength > MAX_SOURCE_BYTES) {', 'if (byteLength <= 0) {'],
    ['缩略图解码长度核对', 'if (decoded.byteLength !== declaredBytes || decoded.byteLength <= 0) {',
      'if (decoded.byteLength <= 0) {'],
    ['缩略图源像素限制', 'if (width * height > MAX_COPY_PIXELS) {', 'if (false) {'],
    ['缩略图等比缩放', 'const scale: number = longest > MAX_THUMBNAIL_SIDE ? MAX_THUMBNAIL_SIDE / longest : 1;',
      'const scale: number = 1;'],
    ['缩略图传入解码尺寸', 'desiredSize: desired', 'desiredSize: { width: 1, height: 1 }'],
    ['缩略图实际解码尺寸限制',
      'actualWidth > MAX_THUMBNAIL_SIDE || actualHeight > MAX_THUMBNAIL_SIDE ||', 'false ||'],
    ["缩略图 JPEG 格式", "format: 'image/jpeg',", "format: 'image/png',"],
    ['缩略图输出容量上限', 'bufferSize: MAX_THUMBNAIL_BYTES + 1,', 'bufferSize: MAX_THUMBNAIL_BYTES * 2,'],
    ['缩略图 24KiB 限制', 'encoded.byteLength > MAX_THUMBNAIL_BYTES) {', 'false) {'],
    ['缩略图编码原始输出', 'new Uint8Array(encoded)', 'new Uint8Array(0)'],
    ['缩略图 JPEG data URL', "return 'data:image/jpeg;base64,' + base64;",
      "return 'data:image/png;base64,' + base64;"],
    ['分享忽略拒绝结果', "    if (outcome.status !== 'ok') {\n      return false;\n    }\n    const shareName",
      '    const shareName'],
    ['分享文件名净化复用', 'const shareName: string = safeFileName(name, outcome.mediaType);',
      'const shareName: string = name;'],
    ['分享原始字节不转码', 'share(shareName, outcome.bytes, (): boolean => stillCurrent(current))',
      'share(shareName, new ArrayBuffer(0), (): boolean => stillCurrent(current))'],
    ['分享迟到校验',
      '    const shared: boolean = await share(shareName, outcome.bytes, (): boolean => stillCurrent(current));\n    if (!stillCurrent(current)) {\n      return false;\n    }\n    return shared === true;',
      '    return await share(shareName, outcome.bytes, (): boolean => stillCurrent(current));'],
    ['缩略图释放 ImagePacker', 'await packer.release();', 'await Promise.resolve();'],
    ['缩略图释放 ImageSource',
      '    if (source !== undefined) {\n      try {\n        await source.release();\n      } catch (_err) {\n        // 已释放或失效。\n      }\n    }\n  }\n}',
      '    if (source !== undefined) {\n      try {\n        await Promise.resolve();\n      } catch (_err) {\n        // 已释放或失效。\n      }\n    }\n  }\n}']
  ];
  let count = 0;
  for (const [label, from, to] of mutations) {
    assert.ok(source.includes(from), '自测未命中变异：' + label);
    const mutant = source.replace(from, to);
    assert.notEqual(mutant, source, '自测变异未生效：' + label);
    let failed = false;
    try {
      verifyStatic(mutant);
      await verifyBehavior(compile(mutant));
      await verifyShare(compile(mutant));
    } catch (err) {
      failed = err instanceof assert.AssertionError || err instanceof Error;
    }
    assert.ok(failed, '自测未检出回归：' + label);
    count++;
  }
  console.log('[self-test] 通过：' + count + ' 个图片动作源码故障注入均被捕获');
}

console.log('PASS 手机历史图片复制/保存：显式动作、本机 data URL、恶意名净化、16MiB/12MP 边界、逐字节保存、仅本机 PixelMap 剪贴板、取消静默、跨会话 current 与异常释放回归');