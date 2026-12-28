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
const OVER_SOURCE = 'data:image/png;base64,' + 'A'.repeat(5592405 * 4) + 'ABC=';
const EXACT_SOURCE = 'data:image/png;base64,' + 'A'.repeat(5592405 * 4) + 'AB==';

assert.equal((OVER_SOURCE.length - 'data:image/png;base64,'.length) * 3 / 4 - 1, MAX_SOURCE_BYTES + 1);
assert.equal((EXACT_SOURCE.length - 'data:image/png;base64,'.length) * 3 / 4 - 2, MAX_SOURCE_BYTES);

function verifyStatic(text) {
  assert.match(text, /export async function runImageAction\(action: string, source: string, name: string,\s*context: common\.Context, current: \(\) => boolean\): Promise<string> \{/,
    'runImageAction 导出签名必须与约定一致');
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
    "'saved'", "'copied'", "'cancelled'", "'failed'", "'too-large'"
  ]) {
    assert.ok(text.includes(part), '图片操作实现缺少约定：' + part);
  }
  for (const part of ['console.', 'hilog', 'fetch(', 'http://', 'https://', 'WebSocket', 'requestPermissions',
    'preferences', 'writeFile', 'appendFile', 'fileIo', 'fs.', 'decodeSync', 'encodeToStringSync', 'setDataSync',
    'photoAccessHelper', 'persistPermission', 'unlink', 'mkdir', 'sendMessage', 'sendPrompt', 'upload',
    'desiredSize', 'createPixelMap({', 'data.localOnly', 'data.shareOption']) {
    assert.ok(!text.includes(part), '禁止日志/网络/持久化/改权限/缩放解码：' + part);
  }
  assert.ok(!/\bany\b|\bunknown\b| as [A-Za-z]/.test(text), '遵守 ArkTS 严格子集，禁止 any/unknown/as');
  assert.ok(!/\b(?:const|let)\s*[{[]/.test(text), '禁止解构赋值');
  const finallyAt = text.indexOf('} finally {');
  assert.ok(finallyAt > 0, '相册复制必须使用 finally 释放资源');
  const tail = text.slice(finallyAt);
  assert.ok(tail.includes('await pixelMap.release()') && tail.includes('await source.release()'),
    'finally 必须释放 PixelMap 与 ImageSource');
  assert.ok(text.indexOf('await pixelMap.release()') < text.indexOf('await source.release()'),
    '先释放 PixelMap 再释放 ImageSource');
}

function compile(text) {
  const code = text.replace(/^import\s[^\n]*\n/gm, '').replace(/^export\s+/gm, '');
  return stripTypeScriptTypes(code + '\n({ runImageAction });', { mode: 'transform' });
}

function fixture(js, options = {}) {
  const state = {
    current: options.current === undefined ? true : options.current,
    currentThrows: options.currentThrows === true,
    currentCalls: 0,
    decodeCalls: 0,
    decodePayloads: [],
    decodedBuffers: [],
    pickerContexts: [],
    picks: [],
    uris: ['content://picker/target'],
    writes: [],
    sourceBuffers: [],
    sourceBufferRefs: [],
    createImageSourceCalls: 0,
    createPixelMapCalls: 0,
    pixelMapArgs: [],
    sources: [],
    maps: [],
    releasedSources: 0,
    releasedMaps: 0,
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
    pixelHeight: options.pixelHeight === undefined ? options.imageHeight ?? 2 : options.pixelHeight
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
          if (state.flipAt === 'createPixelMap') state.current = false;
          if (state.fault === 'createPixelMap') throw new Error('synthetic decode failure');
          if (state.fault === 'createPixelMap-null') return undefined;
          const map = {
            async getImageInfo() {
              if (state.flipAt === 'pixelInfo') state.current = false;
              if (state.fault === 'pixelInfo') throw new Error('synthetic pixel info failure');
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
}

verifyStatic(source);
const js = compile(source);
await verifyBehavior(js);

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
    ['禁止日志', 'const MAX_SOURCE_BYTES: number =', 'console.log(1);\nconst MAX_SOURCE_BYTES: number =']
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
    } catch (err) {
      failed = err instanceof assert.AssertionError || err instanceof Error;
    }
    assert.ok(failed, '自测未检出回归：' + label);
    count++;
  }
  console.log('[self-test] 通过：' + count + ' 个图片动作源码故障注入均被捕获');
}

console.log('PASS 手机历史图片复制/保存：显式动作、本机 data URL、恶意名净化、16MiB/12MP 边界、逐字节保存、仅本机 PixelMap 剪贴板、取消静默、跨会话 current 与异常释放回归');