'use strict';
/*
 * 设备操控 —— HDC 授权认证连接（宿主侧，纯 JS）。
 *
 * 端侧 hdcd 在 127.0.0.1:<port> 上监听；本模块用与官方 hdc 相同的线协议完成：
 *   帧头("HW", 11B) + protobuf PayloadProtect + protobuf SessionHandShake。
 * 认证流程（与 daemon.cpp / server.cpp 对齐）：
 *   1. 主机先发 AUTH_NONE，携带 authtype=1(RSA_3072_SHA512) 的 ASCII TLV；
 *   2. daemon 回 AUTH_PUBLICKEY，主机发 hostname + '\f' + SPKI PEM 公钥；
 *   3. daemon 回 AUTH_SIGNATURE，buf 为 20B token，主机用 RSA-SHA512 签名后 base64 回传；
 *   4. daemon 回 AUTH_OK（已信任/免认证设备可能直接回 AUTH_OK）。
 * 私钥只落应用沙箱（0700/0600），不写日志、不返回给网页。
 */
const crypto = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const HANDSHAKE_CMD = 1;
const AUTH_NONE = 0;
const AUTH_SIGNATURE = 2;
const AUTH_PUBLICKEY = 3;
const AUTH_OK = 4;
const AUTH_FAIL = 5;
const FRAME_HEADER_SIZE = 11;
const VERSION = 'Ver: 3.0.0b';
const DEFAULT_TIMEOUT_MS = 60000;
const TOOL_AUTH_TIMEOUT_MS = 3500;
const AUTH_REQUIRED = '设备连接失效，请在 DSHM「设备与连接」重新授权';

function varint(value) {
  const out = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

function pbKey(field, wireType) {
  return varint(((field << 3) | wireType) >>> 0);
}

function pbVarint(field, value) {
  return Buffer.concat([pbKey(field, 0), varint(value)]);
}

function pbBytes(field, buffer) {
  const body = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer), 'utf8');
  return Buffer.concat([pbKey(field, 2), varint(body.length), body]);
}

function encodeHandshake(fields) {
  const parts = [];
  if (fields.banner) parts.push(pbBytes(1, fields.banner));
  parts.push(pbVarint(2, fields.authType));
  parts.push(pbVarint(3, fields.sessionId >>> 0));
  if (fields.connectKey) parts.push(pbBytes(4, fields.connectKey));
  if (fields.buf && fields.buf.length > 0) parts.push(pbBytes(5, fields.buf));
  if (fields.version) parts.push(pbBytes(6, fields.version));
  return Buffer.concat(parts);
}

function encodeProtect(channelId, commandFlag) {
  return Buffer.concat([
    pbVarint(1, channelId),
    pbVarint(2, commandFlag),
    pbVarint(3, 0),
    pbVarint(4, 9),
  ]);
}

function makeFrame(channelId, commandFlag, payload) {
  const protect = encodeProtect(channelId, commandFlag);
  const head = Buffer.alloc(FRAME_HEADER_SIZE);
  head.write('HW', 0, 'latin1');
  head[2] = 0;
  head[3] = 0;
  head[4] = 1;
  head.writeUInt16BE(protect.length, 5);
  head.writeUInt32BE(payload.length, 7);
  return Buffer.concat([head, protect, payload]);
}

function tlv(tagText, value) {
  const tag = String(tagText).padEnd(16, ' ').slice(0, 16);
  const len = String(String(value).length).padEnd(16, ' ').slice(0, 16);
  return Buffer.from(tag + len + value, 'utf8');
}

function readVarint(buffer, offset) {
  let result = 0;
  let shift = 0;
  while (offset < buffer.length) {
    const byte = buffer[offset++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [result >>> 0, offset];
    shift += 7;
    if (shift > 35) return [null, offset];
  }
  return [null, offset];
}

function decodeHandshake(buffer) {
  const out = { banner: '', authType: 0, sessionId: 0, connectKey: '', buf: Buffer.alloc(0), version: '' };
  let offset = 0;
  while (offset < buffer.length) {
    let key;
    [key, offset] = readVarint(buffer, offset);
    if (key === null) break;
    const field = key >>> 3;
    const wireType = key & 7;
    if (wireType === 0) {
      let value;
      [value, offset] = readVarint(buffer, offset);
      if (field === 2) out.authType = value;
      else if (field === 3) out.sessionId = value;
    } else if (wireType === 2) {
      let length;
      [length, offset] = readVarint(buffer, offset);
      if (length === null || offset + length > buffer.length) break;
      const value = buffer.subarray(offset, offset + length);
      offset += length;
      if (field === 1) out.banner = value.toString('utf8');
      else if (field === 4) out.connectKey = value.toString('utf8');
      else if (field === 5) out.buf = Buffer.from(value);
      else if (field === 6) out.version = value.toString('utf8');
    } else {
      break;
    }
  }
  return out;
}

function decodeProtect(buffer) {
  const out = { channelId: 0, commandFlag: 0, checkSum: 0, vCode: 0 };
  let offset = 0;
  while (offset < buffer.length) {
    let key;
    [key, offset] = readVarint(buffer, offset);
    if (key === null) break;
    const field = key >>> 3;
    const wireType = key & 7;
    if (wireType === 0) {
      let value;
      [value, offset] = readVarint(buffer, offset);
      if (field === 1) out.channelId = value;
      else if (field === 2) out.commandFlag = value;
      else if (field === 3) out.checkSum = value;
      else if (field === 4) out.vCode = value;
    } else {
      break;
    }
  }
  return out;
}

function ensureKeyPair(keyDir) {
  const privatePath = path.join(keyDir, 'private.pem');
  const publicPath = path.join(keyDir, 'public.pem');
  try {
    const publicKey = fs.readFileSync(publicPath, 'utf8');
    const privateKey = fs.readFileSync(privatePath, 'utf8');
    if (publicKey.includes('BEGIN PUBLIC KEY') && privateKey.includes('BEGIN PRIVATE KEY')) {
      return { publicKey, privateKey };
    }
  } catch (e) {
    /* 首次运行或文件不完整：重新生成 */
  }
  const pair = crypto.generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(keyDir, 0o700); } catch (e) { /* 忽略不支持 chmod 的挂载 */ }
  fs.writeFileSync(privatePath, pair.privateKey, { mode: 0o600 });
  fs.writeFileSync(publicPath, pair.publicKey, { mode: 0o644 });
  try { fs.chmodSync(privatePath, 0o600); } catch (e) { /* 同上 */ }
  return pair;
}

function signToken(privateKey, token) {
  // daemon 用 RSA_PKCS1_PSS_PADDING + SHA512 + SALTLEN_AUTO 校验。
  return crypto.sign('sha512', token, {
    key: privateKey,
    padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
    saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
  }).toString('base64');
}

/** 解析握手 buf 里的 ASCII TLV（tag 16B + len 16B + value）。 */
function parseTlvMap(buffer) {
  const text = buffer.toString('latin1');
  const map = new Map();
  let offset = 0;
  while (offset + 32 <= text.length) {
    const tag = text.slice(offset, offset + 16).trim();
    const len = Number.parseInt(text.slice(offset + 16, offset + 32).trim(), 10);
    offset += 32;
    if (!Number.isFinite(len) || len < 0 || offset + len > text.length) break;
    map.set(tag, Buffer.from(text.slice(offset, offset + len), 'latin1'));
    offset += len;
  }
  return map;
}

/**
 * 连接并完成认证；成功时返回仍然存活的 connection（可用于后续 shell）。
 * AUTH_OK 只有 daemonauthstatus=SUCCESS 才算最终成功；DAEMON_UNAUTH 是
 * “等待用户在手机上确认”的中间通知，必须继续等 SIGNATURE 挑战。
 */
function connectAndAuth(port, options) {
  const opts = options || {};
  const keyDir = opts.keyDir;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const keyPair = ensureKeyPair(keyDir);
  const hostname = os.hostname() || 'dshm';
  const sessionId = crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff;
  const channelId = 1;

  return new Promise((resolve) => {
    let settled = false;
    let authed = false;
    let closed = false;
    let stage = 'connect';
    let buffer = Buffer.alloc(0);
    const channels = new Map();
    let nextChannel = 2;
    let socket = null;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      closed = true;
      if (timer !== null) clearTimeout(timer);
      try { if (socket) socket.destroy(); } catch (e) { /* ignore */ }
      resolve(result);
    };
    const connection = {
      get open() { return !closed; },
      exec(command, execTimeoutMs) {
        return new Promise((execResolve) => {
          if (closed || socket === null) { execResolve({ ok: false, error: '会话已关闭' }); return; }
          const cmdChannel = nextChannel++;
          const decoder = new StringDecoder('utf8');
          let output = '';
          const end = (error) => {
            if (!channels.delete(cmdChannel)) return;
            clearTimeout(execTimer);
            output += decoder.end();
            execResolve(error ? { ok: false, error, output } : { ok: true, output });
          };
          const execTimer = setTimeout(() => {
            end('命令执行超时');
            connection.close();
          }, Number.isFinite(execTimeoutMs) ? execTimeoutMs : 30000);
          channels.set(cmdChannel, { end, receive(flag, payload) {
            if (flag === 10) output += decoder.write(payload);
            else if (flag === 2) {
              // hdcd sends a close with a remaining peer notification count.
              if (payload[0] > 0) socket.write(makeFrame(cmdChannel, 2, Buffer.from([payload[0] - 1])));
              end();
            }
          } });
          const data = Buffer.isBuffer(command) ? command : Buffer.from(String(command), 'utf8');
          socket.write(makeFrame(cmdChannel, 1001, data));
        });
      },
      close() {
        for (const channel of channels.values()) channel.end('设备会话已关闭，操作结果未知');
        if (closed) { try { if (socket) socket.destroy(); } catch (e) { /* ignore */ } return; }
        closed = true;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        try { if (socket) socket.destroy(); } catch (e) { /* ignore */ }
      },
    };

    socket = net.connect({ host: opts.host || '127.0.0.1', port }, () => {
      stage = 'handshake';
      const handshake = encodeHandshake({
        banner: 'OHOS HDC',
        authType: AUTH_NONE,
        sessionId,
        connectKey: `dshm:${port}`,
        buf: tlv('authtype', '1'),
        version: VERSION,
      });
      socket.write(makeFrame(channelId, HANDSHAKE_CMD, handshake));
    });
    timer = setTimeout(() => {
      finish({ ok: false, stage, error: opts.interactive === false ? AUTH_REQUIRED : '认证超时：请确认已在手机上允许调试' });
    }, timeoutMs);

    const sendHandshake = (authType, payload) => {
      const handshake = encodeHandshake({
        banner: 'OHOS HDC',
        authType,
        sessionId,
        connectKey: `dshm:${port}`,
        buf: payload,
        version: VERSION,
      });
      socket.write(makeFrame(channelId, HANDSHAKE_CMD, handshake));
    };

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= FRAME_HEADER_SIZE) {
        if (buffer.subarray(0, 2).toString('latin1') !== 'HW') {
          finish({ ok: false, stage, error: 'hdc 帧头不匹配' });
          return;
        }
        const headSize = buffer.readUInt16BE(5);
        const dataSize = buffer.readUInt32BE(7);
        const total = FRAME_HEADER_SIZE + headSize + dataSize;
        if (buffer.length < total) return;
        const protect = decodeProtect(buffer.subarray(FRAME_HEADER_SIZE, FRAME_HEADER_SIZE + headSize));
        const payload = buffer.subarray(FRAME_HEADER_SIZE + headSize, total);
        buffer = buffer.subarray(total);
        if (authed) {
          channels.get(protect.channelId)?.receive(protect.commandFlag, payload);
          continue;
        }
        // 认证阶段只看握手命令；通道关闭/状态帧一律忽略。
        if (protect.commandFlag !== HANDSHAKE_CMD) continue;
        const handshake = decodeHandshake(payload);
        if (handshake.authType === AUTH_PUBLICKEY) {
          stage = 'publickey';
          const body = Buffer.concat([
            Buffer.from(hostname, 'utf8'),
            Buffer.from('\f', 'utf8'),
            Buffer.from(keyPair.publicKey, 'utf8'),
          ]);
          sendHandshake(AUTH_PUBLICKEY, body);
        } else if (handshake.authType === AUTH_SIGNATURE) {
          stage = 'signature';
          const signature = signToken(keyPair.privateKey, handshake.buf);
          sendHandshake(AUTH_SIGNATURE, Buffer.from(signature, 'utf8'));
        } else if (handshake.authType === AUTH_OK) {
          const status = parseTlvMap(handshake.buf).get('daemonauthstatus');
          const statusText = status ? status.toString('utf8') : '';
          if (statusText === 'SUCCESS') {
            authed = true;
            stage = 'ok';
            if (timer !== null) clearTimeout(timer);
            timer = null;
            if (settled) return;
            settled = true;
            resolve({ ok: true, stage: 'ok', connection });
          } else {
            if (opts.interactive === false) {
              finish({ ok: false, stage: 'waiting-user', error: AUTH_REQUIRED });
              return;
            }
            // DAEMON_UNAUTH：等待用户点“允许”，继续等 SIGNATURE。
            stage = 'waiting-user';
          }
        } else if (handshake.authType === AUTH_FAIL) {
          const message = handshake.buf.toString('utf8').trim();
          finish({ ok: false, stage: 'auth', error: message || '设备未授权' });
          return;
        }
      }
    });
    socket.on('error', (error) => {
      finish({ ok: false, stage, error: opts.interactive === false && !authed
        ? AUTH_REQUIRED : `连接失败：${error.code || error.message}` });
    });
    socket.on('close', () => {
      if (authed) { connection.close(); return; }
      finish({ ok: false, stage, error: '连接被对端关闭（未完成认证）' });
    });
  });
}

/** 仅完成认证，随后关闭连接。 */
async function authenticate(port, options) {
  const result = await connectAndAuth(port, options);
  if (result.ok) {
    result.connection.close();
    return { ok: true, stage: 'ok' };
  }
  return result;
}

/** 认证并执行一条 shell 命令（每次独立短连接）。 */
async function runShell(port, command, options) {
  const opts = options || {};
  if (opts.uiSession) return opts.uiSession.exec(port, command, opts);
  const result = await connectAndAuth(port, opts);
  if (!result.ok) return result;
  try {
    return await result.connection.exec(command, opts.commandTimeoutMs);
  } finally {
    result.connection.close();
  }
}

// One authenticated transport for consecutive structured UI tools. The raw
// command route remains independent. A failed write is never replayed.
function createUiSession(connect = connectAndAuth, idleMs = 120000) {
  let active;
  function close() {
    if (!active) return;
    clearTimeout(active.timer);
    active.connection?.close();
    active = undefined;
  }
  function arm(slot) {
    clearTimeout(slot.timer);
    if (active === slot && !slot.busy) {
      slot.timer = setTimeout(close, idleMs);
      slot.timer.unref?.();
    }
  }
  async function acquire(port, opts) {
    if (!active || active.port !== port || active.connection?.open === false) {
      close();
      const slot = { port, busy: 0 };
      active = slot;
      slot.ready = connect(port, opts).then(result => {
        if (active !== slot) {
          result.connection?.close();
          return { ok: false, error: '调试端口已切换' };
        }
        if (result.ok) slot.connection = result.connection;
        else close();
        return result;
      }).catch(error => {
        if (active === slot) close();
        return { ok: false, error: error.message };
      });
    }
    const slot = active;
    const result = await slot.ready;
    if (result.ok && active !== slot) return { ok: false, error: '设备会话已切换' };
    if (result.ok) arm(slot);
    return result;
  }
  function connected(port) {
    return active?.port === port && active.connection?.open === true;
  }
  return { close, acquire, connected, async exec(port, cmd, opts) {
    const result = await acquire(port, opts);
    if (!result.ok) return result;
    const slot = active;
    if (!slot || slot.connection !== result.connection) return { ok: false, error: '设备会话已切换' };
    clearTimeout(slot.timer);
    slot.busy++;
    try { return await slot.connection.exec(cmd, opts.commandTimeoutMs); }
    finally { slot.busy--; arm(slot); }
  } };
}

const observations = new Map();

// hdcd signals channel closure, not the remote program's exit status.
async function runAction(port, command, options) {
  const marker = '__dshm_ui_status__';
  const result = await runShell(port, command + '; echo ' + marker + '$?', options);
  if (!result.ok) return result;
  const match = result.output.match(/__dshm_ui_status__(\d+)\s*$/);
  const output = result.output.slice(0, match ? match.index : undefined).trim();
  if (!match || match[1] !== '0' || /^(?:error\s*:|error code\s*:|usage\s*:|invalid (?:command|parameter)|missing parameter)/im.test(output)) {
    return { ok: false, error: output.slice(0, 500) || '设备未确认动作成功' };
  }
  return { ok: true, output };
}

function touch(port, x, y, opts) {
  return runAction(port, `if command -v uinput >/dev/null; then uinput -T -c ${x} ${y} 25; else uitest uiInput click ${x} ${y}; fi`, opts);
}

function parseBounds(bounds) {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(String(bounds || ''));
  if (match === null) return null;
  const x1 = Number(match[1]);
  const y1 = Number(match[2]);
  const x2 = Number(match[3]);
  const y2 = Number(match[4]);
  return { x1, y1, x2, y2, cx: Math.floor((x1 + x2) / 2), cy: Math.floor((y1 + y2) / 2) };
}

function findLayoutAttribute(node, key) {
  if (node === null || typeof node !== 'object') return '';
  const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {};
  if (typeof attributes[key] === 'string' && attributes[key].length > 0) return attributes[key];
  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) {
    const found = findLayoutAttribute(child, key);
    if (found.length > 0) return found;
  }
  return '';
}

function flattenLayout(node, out) {
  if (node === null || typeof node !== 'object') return out;
  const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {};
  const text = typeof attributes.text === 'string' ? attributes.text : '';
  const label = [attributes.accessibilityText, attributes.description, attributes.contentDescription, attributes['content-desc'], attributes.hint]
    .find((value) => typeof value === 'string' && value.length > 0) || '';
  if (text.length > 0 || attributes.type || attributes.accessibilityId || label) {
    out.push({
      text,
      label,
      type: typeof attributes.type === 'string' ? attributes.type : '',
      id: typeof attributes.accessibilityId === 'string' ? attributes.accessibilityId : '',
      bounds: typeof attributes.bounds === 'string' ? attributes.bounds : '',
      clickable: String(attributes.clickable).toLowerCase() === 'true',
    });
  }
  const children = Array.isArray(node.children) ? node.children : [];
  for (const child of children) flattenLayout(child, out);
  return out;
}

/** 读取当前界面布局树（可见节点）。 */
async function focusedWindow(port, opts) {
  const wm = await runShell(port, 'hidumper -s WindowManagerService -a -a', opts);
  const focus = wm.ok && /^Focus window:\s*(\d+)\s*$/m.exec(wm.output);
  if (!focus) return null;
  for (const line of wm.output.split('\n')) {
    const row = /^.*?\s+(\d+)\s+\d+\s+(\d+)\s+-?\d+\s+-?\d+\s+-?\d+\s+-?\d+\s+-?\d+\s+\[\s*(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\d+)\s*\]/.exec(line);
    if (row && row[2] === focus[1]) {
      return { id: focus[1], display: Number(row[1]), x: Number(row[3]), y: Number(row[4]),
        width: Number(row[5]), height: Number(row[6]) };
    }
  }
  return { id: focus[1] };
}

async function dumpLayout(port, id, opts) {
  const layoutPath = `/data/local/tmp/dshm_layout_${crypto.randomBytes(16).toString('hex')}.json`;
  const scope = id === null ? '' : ' -w ' + id;
  const cat = await runShell(port,
    `uitest dumpLayout${scope} -p ${layoutPath} > /dev/null && toybox cat ${layoutPath}; toybox rm -f ${layoutPath}`, opts);
  if (!cat.ok) return cat;
  try { return { ok: true, root: JSON.parse(cat.output) }; }
  catch { return { ok: false, error: '布局 JSON 解析失败' }; }
}

async function observe(port, options) {
  const opts = options || {};
  const specificWindow = opts.windowId !== undefined;
  if (specificWindow && (typeof opts.windowId !== 'string' || !/^\d+$/.test(opts.windowId) ||
      typeof opts.bundle !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(opts.bundle) || opts.allWindows)) {
    return { ok:false, error:'读取指定窗口需要一个窗口编号和对应的应用包名' };
  }
  const now = Date.now();
  for (const [id, entry] of observations) {
    if (now - entry.capturedAt > 30000) observations.delete(id);
  }
  if (opts.snapshotId) {
    const entry = observations.get(opts.snapshotId);
    if (!entry || entry.port !== port) return { ok: false, error: '界面快照已过期，请重新读取第一页' };
    if (specificWindow && (entry.result.windowId !== opts.windowId || entry.result.bundle !== opts.bundle)) {
      return { ok:false, error:'快照所对应的窗口或应用不同' };
    }
    return entry.result;
  }
  const snapshotId = crypto.randomBytes(16).toString('hex');
  let windowId = null;
  if (specificWindow) {
    windowId = opts.windowId;
  } else if (!opts.allWindows) {
    // WindowManager's dump must be captured directly; piping it through grep
    // on the tablet can silently return only the service header.
    windowId = (await focusedWindow(port, opts))?.id ?? null;
  }
  let cat = await dumpLayout(port, windowId, opts);
  if (!specificWindow && windowId !== null && (!cat.ok || !findLayoutAttribute(cat.root, 'bundleName')
      || findLayoutAttribute(cat.root, 'focused') === 'false')) {
    windowId = null;
    cat = await dumpLayout(port, null, opts);
  }
  if (!cat.ok) return cat;
  const roots = layoutWindows(cat.root);
  const root = specificWindow ? roots.find(n => n.attributes?.hostWindowId === windowId &&
    n.attributes?.bundleName === opts.bundle) : cat.root;
  if (!root) return { ok:false, error:'当前读不到指定应用窗口的内容' };
  const raw = (Array.isArray(root) ? root : [root]).reduce((out,node) => flattenLayout(node,out), []);
  const nodes = raw.filter(node => node.text.length > 0 || node.clickable || node.id.length > 0 || node.label.length > 0 || node.type.length > 0);
  const capturedAt = Date.now();
  const bundle = findLayoutAttribute(root, 'bundleName');
  const page = findLayoutAttribute(root, 'pagePath');
  const result = { ok: true, bundle, page, nodes, snapshotId, capturedAt, windowId };
  if (specificWindow) result.scopedRead = true;
  if (opts.allWindows) {
    result.windows = roots.flatMap(({attributes:a}) => a?.bundleName && /^\d+$/.test(a.hostWindowId)
      ? [{bundle:a.bundleName,windowId:a.hostWindowId,focused:a.focused === 'true'}] : []).slice(0,20);
  }
  if (observations.size >= 8) observations.delete(observations.keys().next().value);
  observations.set(snapshotId, { port, capturedAt, result });
  return result;
}

/** 点击：优先按坐标；否则按文本模糊匹配可点击节点的中心。 */
async function tap(port, target, options) {
  const opts = options || {};
  if (target.expect !== undefined) return tapAndWait(port, target, opts);
  if (Number.isInteger(target.x) && Number.isInteger(target.y)) {
    return touch(port, target.x, target.y, opts);
  }
  const wanted = typeof target.text === 'string' ? target.text.trim() : '';
  if (wanted.length === 0) return { ok: false, error: '缺少 text 或坐标' };
  const observation = await observe(port, opts);
  if (!observation.ok) return observation;
  const exact = observation.nodes.filter(node => node.text === wanted || node.label === wanted);
  const matches = exact.length ? exact : observation.nodes.filter(node => node.text.includes(wanted) || node.label.includes(wanted));
  const hit = matches.find((node) => node.clickable) || matches[0];
  if (!hit) return { ok: false, error: `未找到文本：${wanted}` };
  const bounds = parseBounds(hit.bounds);
  if (bounds === null) return { ok: false, error: '目标节点没有坐标' };
  const result = await touch(port, bounds.cx, bounds.cy, opts);
  return { ...result, hit: hit.text, x: bounds.cx, y: bounds.cy };
}

function layoutWindows(tree) {
  return Array.isArray(tree) ? tree : tree?.attributes?.bundleName ? [tree] : tree?.children || [];
}

function scopedRoot(tree, windowId, bundle) {
  return layoutWindows(tree).find(node => node.attributes?.hostWindowId === windowId &&
    node.attributes.focused === 'true' && node.attributes.bundleName === bundle);
}

function visibleControls(root) {
  const nodes = [];
  const dialogs = new Set();
  function walk(node, web = false, dialog = undefined, enabled = true) {
    const a = node.attributes || {};
    web ||= a.type === 'rootWebArea';
    if (!web && (a.visible === 'false' || Number(a.opacity || 1) === 0)) return;
    const bounds = parseBounds(a.bounds);
    if (a.visible !== 'false' && bounds && bounds.x2 > bounds.x1 && bounds.y2 > bounds.y1) {
      if (/^(dialog|alertDialog)$/i.test(a.type)) {
        dialogs.add(node);
        dialog = node;
      }
      nodes.push({ a, bounds, dialog, enabled:enabled && a.enabled !== 'false' });
    }
    for (const child of node.children || []) walk(child, web, dialog, enabled && a.enabled !== 'false');
  }
  walk(root);
  if (dialogs.size > 1) return null;
  return dialogs.size ? nodes.filter(n => dialogs.has(n.dialog)) : nodes;
}

async function tapAndWait(port, { bundle, text, role, expect, x, y }, options) {
  if (typeof bundle !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(bundle) ||
      typeof text !== 'string' || !text.trim() || typeof expect !== 'string' || !expect.trim() ||
      x !== undefined || y !== undefined) {
    return { ok: false, error: '点击并验证需给出包名、精确控件文本和预期出现的文本' };
  }
  const opts = { ...options, commandTimeoutMs: 4000 };
  const window = await focusedWindow(port, opts);
  if (!window || !(window.width > 0 && window.height > 0)) return { ok: false, error: '无法读取前台窗口范围' };
  const read = async () => {
    const dump = await dumpLayout(port, window.id, opts);
    if (!dump.ok) return dump;
    const root = scopedRoot(dump.root, window.id, bundle);
    const nodes = root && visibleControls(root);
    return nodes ? { ok: true, nodes } : { ok: false, error: '前台应用已变化或存在多个弹窗' };
  };
  const before = await read();
  if (!before.ok) return before;
  const named = (a, value) => [a.text, a.description, a.accessibilityText, a.hint].includes(value);
  const targetVisible = nodes => nodes.some(({a}) => named(a, expect.trim()));
  if (targetVisible(before.nodes)) return { ok: true, clicked: false, observed: expect.trim() };
  const matches = before.nodes.filter(({a,enabled}) => enabled && a.clickable === 'true' &&
    named(a, text.trim()) && (!role || role === a.type));
  if (matches.length !== 1) return { ok: false, error: `找到 ${matches.length} 个可点击目标，请重新观察并指定控件类型` };
  const { cx, cy } = matches[0].bounds;
  const focus = await focusedWindow(port, opts);
  if (opts.cancelled?.() || !focus || ['id','display','x','y','width','height'].some(key => focus[key] !== window[key]) ||
      cx < window.x || cy < window.y || cx >= window.x + window.width || cy >= window.y + window.height) {
    return { ok: false, error: '前台窗口或控件位置已变化，未点击' };
  }
  const clicked = await touch(port, cx, cy, opts);
  if (!clicked.ok) return { ...clicked, error: `点击结果未确认。请观察后再决定下一步。 ${clicked.error}` };
  for (let attempt = 0; attempt < 3 && !opts.cancelled?.(); attempt++) {
    const after = await read();
    if (!after.ok) return { ...after, error: `已发送点击。 ${after.error}` };
    if (targetVisible(after.nodes)) return { ok: true, clicked: true, observed: expect.trim() };
  }
  return { ok: false, error: '已发送一次点击，未看到预期控件。请观察后再决定下一步' };
}

/** 滑动：方向式（up/down/left/right）或显式起止坐标。 */
async function swipe(port, params, options) {
  const opts = options || {};
  const count = params.count ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 10) return { ok: false, error: 'count 必须是 1–10 的整数' };
  if (count > 1) return repeatSwipe(port, params, count, opts);
  return swipeOnce(port, params, opts);
}

async function swipeOnce(port, params, opts, window) {
  let display = 0;
  let x1, y1, x2, y2;
  if ([params.x1, params.y1, params.x2, params.y2].every((v) => Number.isInteger(v))) {
    ({ x1, y1, x2, y2 } = params);
  } else {
    const win = window ?? await focusedWindow(port, opts);
    if (!win || !(win.width > 0 && win.height > 0)) return { ok:false, error:'无法确定前台窗口范围，请提供滑动起止坐标' };
    display = win.display;
    const cx = win.x + Math.floor(win.width / 2);
    const cy = win.y + Math.floor(win.height / 2);
    const dx = Math.floor(win.width / 4);
    const dy = Math.floor(win.height / 5);
    const direction = String(params.direction || '').toLowerCase();
    if (direction === 'up') { x1 = cx; y1 = cy + dy; x2 = cx; y2 = cy - dy; }
    else if (direction === 'down') { x1 = cx; y1 = cy - dy; x2 = cx; y2 = cy + dy; }
    else if (direction === 'left') { x1 = cx + dx; y1 = cy; x2 = cx - dx; y2 = cy; }
    else if (direction === 'right') { x1 = cx - dx; y1 = cy; x2 = cx + dx; y2 = cy; }
    else return { ok: false, error: 'direction 必须是 up/down/left/right' };
  }
  return runAction(port, `if command -v uinput >/dev/null; then uinput${display ? ' -D ' + display : ''} -T -m ${x1} ${y1} ${x2} ${y2} 160; else uitest uiInput swipe ${x1} ${y1} ${x2} ${y2} 1200 ${display}; fi`, opts);
}

async function repeatSwipe(port, params, count, opts) {
  const { bundle, direction } = params;
  if (typeof bundle !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(bundle)
      || !['up', 'down', 'left', 'right'].includes(direction)
      || ['x1', 'y1', 'x2', 'y2'].some(key => params[key] !== undefined)) {
    return { ok: false, completed: 0, error: '连续滑动需提供目标应用包名和方向' };
  }
  // A recent device_observe already established the bundle for this window.
  // The WindowManager check below still runs immediately before each gesture.
  const saved = typeof params.snapshotId === 'string' && observations.get(params.snapshotId);
  const fresh = saved && !saved.result.scopedRead && saved.port === port && Date.now() - saved.capturedAt <= 10000;
  const observation = fresh ? saved.result : await observe(port, opts);
  if (!observation.ok || observation.bundle !== bundle || !observation.windowId) {
    return { ok: false, completed: 0, error: '无法确认目标应用在前台。请打开并观察目标应用后重试' };
  }
  for (let completed = 0; completed < count; completed++) {
    if (completed) await delay(900);
    const win = await focusedWindow(port, opts);
    if (win?.id !== observation.windowId) {
      return { ok: false, completed, error: `已确认滑动 ${completed}/${count} 次，前台窗口已变化` };
    }
    const result = await swipeOnce(port, { direction }, opts, win);
    if (!result.ok) {
      return { ok: false, completed, error: `已确认滑动 ${completed}/${count} 次，当前动作未确认：${result.error}` };
    }
  }
  return { ok: true, completed: count };
}

const ALLOWED_KEYS = new Set(['Back', 'Home', 'Power']);
/** 按键。 */
async function key(port, name, options) {
  if (!ALLOWED_KEYS.has(name)) return { ok: false, error: 'key 只允许 Back/Home/Power' };
  return runAction(port, `uitest uiInput keyEvent ${name}`, options || {});
}

/** 向当前焦点输入文本（禁止引号/组合符，避免命令注入）。 */
async function inputText(port, text, options) {
  const value = String(text || '');
  if (value.length === 0) return { ok: false, error: '文本为空' };
  if (/['"`;&|$<>]/.test(value)) return { ok: false, error: '文本含不支持的字符' };
  return runAction(port, `uitest uiInput text '${value}'`, options || {});
}

/** 拉起应用。 */
async function launch(port, bundleName, abilityName, options) {
  if (!/^[A-Za-z][A-Za-z0-9_.]*$/.test(String(bundleName || ''))) return { ok: false, error: 'bundleName 非法' };
  if (abilityName !== undefined && !/^[A-Za-z][A-Za-z0-9_.]*$/.test(String(abilityName))) {
    return { ok: false, error: 'abilityName 非法' };
  }
  const opts = options || {};
  const cache = opts.launchCache;
  const key = port + '/' + bundleName;
  let ability = abilityName || cache?.get(key);
  if (!ability) {
    const info = await runShell(port, `bm dump -n ${bundleName}`, opts);
    if (!info.ok) return info;
    try {
      const bundle = JSON.parse(info.output.slice(info.output.indexOf('{')));
      const modules = bundle.hapModuleInfos || [];
      const named = modules.filter(m => bundle.entryModuleName && m.moduleName === bundle.entryModuleName);
      const entries = named.length ? named : modules.filter(m => m.moduleType === 1 || m.moduleType === 'entry');
      if (entries.length === 1) {
        const entry = entries[0];
        ability = entry.mainElementName || entry.mainAbility;
        // Some system apps declare a qualified mainElementName while aa
        // accepts only the short name registered in the module's abilityInfos.
        const names = (entry.abilityInfos || []).map(item => item.name).filter(Boolean);
        if (ability && names.length && !names.includes(ability)) {
          const aliases = names.filter(name => ability.endsWith('.' + name) || name.endsWith('.' + ability));
          if (aliases.length === 1) ability = aliases[0];
        }
      }
    } catch { /* older devices may not supply structured package information */ }
  }
  if (ability && !/^[A-Za-z][A-Za-z0-9_.]*$/.test(ability)) return { ok: false, error: '无效的应用入口' };
  const result = await runAction(port, `aa start -b ${bundleName}${ability ? ' -a ' + ability : ''} -W`, opts);
  if (!result.ok || !/^start ability successfully\.?\s*$/im.test(result.output)) {
    if (!abilityName) cache?.delete(key);
    return result.ok ? { ok: false, error: result.output || '系统未确认应用启动' } : result;
  }
  if (cache && !abilityName && ability) {
    if (cache.size >= 64 && !cache.has(key)) cache.delete(cache.keys().next().value);
    cache.set(key, ability);
  }
  return result;
}

const DOUYIN = 'com.ss.hm.ugc.aweme';

function douyinVideoId(key) {
  return /^(\d+)o_feed_play(?:er_view)?$/.exec(key || '')?.[1] ||
    /^homepage_hot0?(\d{19})o_sim_player_view$/.exec(key || '')?.[1];
}

function identifyDouyinFeed(root, windowId) {
  const win = scopedRoot(root, windowId, DOUYIN);
  if (!win) return { state: 'different-window' };
  let area;
  let dialog = false;
  const videos = new Set();
  function scan(node, inFeed = false) {
    const a = node.attributes || {};
    if (a.visible === 'false' || Number(a.opacity || 1) === 0) return;
    if (/^(dialog|alertDialog)$/i.test(a.type)) dialog = true;
    if (a.type === 'Swiper' && (a.id === 'homepage_hot_1')) {
      inFeed = true;
      area = parseBounds(a.bounds);
    }
    if (inFeed) {
      const video = douyinVideoId(a.id);
      if (video) videos.add(video);
    }
    for (const child of node.children || []) scan(child, inFeed);
  }
  scan(win);
  if (dialog) return { state: 'blocked' };
  if (!area || area.x2 <= area.x1 || area.y2 - area.y1 < 10 || videos.size !== 1) return { state: 'loading' };
  return { state: 'feed', area, item: videos.values().next().value };
}

function readNativeDouyinFeed(output, windowId) {
  const lines = output.split(/\r?\n/);
  const headingEnd = lines.findIndex(line => /^\s*\|-> /.test(line));
  if (headingEnd < 0) return null;
  const heading = lines.slice(0, headingEnd).map(line => line.trim());
  if (!heading.includes('WinId: ' + windowId) || !heading.some(line => line.startsWith('bundleName:'))) return null;
  if (!heading.includes('bundleName:' + DOUYIN) || !heading.includes('IsVisible: true')) return { state:'different-window' };
  const videos = new Set();
  const stack = [];
  let area, swiperId, seenFeed = false;
  for (let i = headingEnd; i < lines.length; i++) {
    const node = /^( *)\|-> ([\w]+) childSize:\d+\s*$/.exec(lines[i]);
    if (!node || !/^\s*\| ID: \d+\s*$/.test(lines[i + 1] || '')) continue;
    const key = /^\s*\| compid:\s*(\S*)\s*$/.exec(lines[i + 2] || '');
    if (!key) continue;
    const depth = node[1].length;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop();
    const parent = stack.at(-1);
    let bounds;
    // The geometry block is consecutive on the supported ArkUI dump. Get
    // it within this node so that another node cannot supply its bounds.
    for (let j = i + 3; j < Math.min(i + 30, lines.length); j++) {
      if (/^\s*\|-> /.test(lines[j])) break;
      const top = /^\s*\| top: (-?\d+(?:\.\d+)?)\s*$/.exec(lines[j]);
      if (!top) continue;
      const left = /^\s*\| left: (-?\d+(?:\.\d+)?)\s*$/.exec(lines[j + 1] || '');
      const width = /^\s*\| width: (\d+(?:\.\d+)?)\s*$/.exec(lines[j + 2] || '');
      const height = /^\s*\| height: (\d+(?:\.\d+)?)\s*$/.exec(lines[j + 3] || '');
      if (!left || !width || !height || !/^\s*\| visible: 1\s*$/.test(lines[j + 4] || '')) break;
      const x = Number(left[1]), y = Number(top[1]);
      bounds = { x1: Math.ceil(x), y1: Math.ceil(y), x2: Math.floor(x + Number(width[1])), y2: Math.floor(y + Number(height[1])) };
      break;
    }
    const visible = Boolean(bounds && parent?.visible !== false);
    const inFeed = parent?.inFeed || (node[2] === 'Swiper' && key[1] === 'homepage_hot_1');
    stack.push({ depth, visible, inFeed });
    if (!visible) continue;
    if (/^(dialog|alertDialog)$/i.test(node[2])) return { state: 'blocked' };
    if (inFeed && key[1] === 'homepage_hot_1') {
      if (seenFeed) return null;
      seenFeed = true;
      area = bounds;
      swiperId = /^\s*\| ID: (\d+)\s*$/.exec(lines[i + 1])?.[1];
    }
    const video = inFeed && douyinVideoId(key[1]);
    if (video) videos.add(video);
  }
  if (!area || area.x2 <= area.x1 || area.y2 - area.y1 < 10 || videos.size !== 1) return { state: 'loading' };
  return { state: 'feed', area, swiperId, item: videos.values().next().value };
}

/** A guarded launch + swipe workflow with independently observed transitions. */
async function browseFeed(port, params, options) {
  const { bundle, count } = params;
  if (bundle !== DOUYIN || !Number.isInteger(count) || count < 1 || count > 10) {
    return { ok: false, error: '推荐流工具支持鸿蒙抖音，count 必须是 1–10 的整数', attempted: 0, verified: 0 };
  }
  const started = Date.now();
  const opts = { ...options, commandTimeoutMs: 4500 };
  const deadline = started + 42000;
  let attempted = 0, verified = 0;
  const result = (ok, error) => ({ ok, error, attempted, verified, elapsedMs: Date.now() - started });
  const stopped = () => opts.cancelled?.() || Date.now() >= deadline;
  if (stopped()) return result(false, '操作已中止');
  const opened = await launch(port, bundle, undefined, opts);
  if (!opened.ok) return { ...result(false, opened.error), stage: opened.stage };
  let windowId, display;
  let nativeReads = 0, layoutReads = 0;
  let nativeAvailable = true;
  async function waitForFeed(previous) {
    const initial = windowId === undefined;
    const limit = initial ? 5 : 3;
    for (let tryIndex = 0; tryIndex < limit && !stopped(); tryIndex++) {
      const readStarted = Date.now();
      const candidate = initial ? (await focusedWindow(port, opts))?.id : windowId;
      if (!candidate) {
        if (!initial) return { error: '无法读取前台窗口' };
        await delay(100);
        continue;
      }
      let feed;
      let nativeSupported = false;
      if (nativeAvailable) {
        const dump = await runShell(port, `hidumper -s WindowManagerService -a "-w ${candidate} -accessibility"`, opts);
        nativeReads++;
        if (dump.ok) feed = readNativeDouyinFeed(dump.output, candidate);
        nativeSupported = Boolean(feed);
        if (!feed && !initial) nativeAvailable = false;
      }
      if (!feed || (tryIndex === limit - 1 && (feed.state === 'loading' || feed.item === previous))) {
        const dump = await dumpLayout(port, candidate, opts);
        layoutReads++;
        if (!dump.ok && !(initial && dump.error === '布局 JSON 解析失败')) return { error: dump.error };
        feed = dump.ok ? identifyDouyinFeed(dump.root, candidate) : { state:'loading' };
      }
      if (feed.state === 'blocked') return { error: '目标页面有弹窗' };
      if (feed.state === 'different-window' && !initial) return { error: '抖音推荐流不在前台' };
      if (feed.state === 'feed' && feed.item !== previous) {
        if (initial || nativeAvailable) {
          const focus = await focusedWindow(port, opts);
          if (focus?.id === candidate) {
            if (initial) {
              windowId = candidate;
              display = focus.display;
              nativeAvailable = nativeSupported;
            }
            return { ...feed, focus };
          }
          if (!initial) return { error: '抖音推荐流不在前台' };
        } else {
          return feed;
        }
      }
      if (tryIndex < limit - 1) await delay(nativeAvailable ? Math.max(50, 170 - (Date.now() - readStarted)) : 180);
    }
    return { error: previous ? '未能确认视频已换页' : '未识别到抖音推荐流' };
  }
  let current = await waitForFeed();
  if (current.error) return result(false, current.error);
  while (verified < count) {
    if (stopped()) return result(false, '操作已中止或达到时限');
    const focus = current.focus || await focusedWindow(port, opts);
    if (stopped() || focus?.id !== windowId) return result(false, '操作已中止或前台窗口已变化');
    const { area } = current;
    if (focus.display !== display || !(focus.width > 0 && focus.height > 0) ||
        area.x1 < focus.x || area.y1 < focus.y || area.x2 > focus.x + focus.width || area.y2 > focus.y + focus.height) {
      return result(false, '窗口位置已变化');
    }
    const position = { x: area.x1, y: area.y1, width: area.x2 - area.x1, height: area.y2 - area.y1, display };
    attempted++;
    const gesture = await swipeOnce(port, { direction: 'up' }, opts, position);
    if (!gesture.ok) return result(false, gesture.error);
    current = await waitForFeed(current.item);
    if (current.error) return result(false, current.error);
    verified++;
  }
  return { ...result(true), nativeReads, layoutReads };
}

/** Dispatch only the action advertised by the existing background window's feed node. */
async function browseBackground(port, { windowId, count }, options) {
  const started = Date.now();
  const opts = { ...options, commandTimeoutMs: 3500 };
  let attempted = 0, verified = 0;
  const result = (ok, error) => ({ ok, error, attempted, verified, elapsedMs: Date.now() - started });
  if (typeof windowId !== 'string' || !/^\d{1,10}$/.test(windowId) || !Number.isInteger(count) || count < 1 || count > 10) {
    return result(false, '需要现有抖音小窗编号和 1–10 次滚动次数');
  }
  const origin = (await focusedWindow(port, opts))?.id;
  if (!origin || origin === windowId) return result(false, '抖音需要保持在非焦点小窗');
  const stopped = () => opts.cancelled?.() || Date.now() - started >= 49000;
  const stillInUse = async () => !stopped() && (await focusedWindow(port, opts))?.id === origin;
  const inspector = (args = '') => runShell(port, `hidumper -s WindowManagerService -a "-w ${windowId} -accessibility${args}"`, opts);
  const read = async () => {
    const dump = await inspector();
    return dump.ok ? readNativeDouyinFeed(dump.output, windowId) : null;
  };
  let current = await read();
  while (verified < count) {
    if (current?.state !== 'feed' || !current.swiperId) return result(false, '后台抖音推荐流不可核验');
    const previous = current.item;
    let forward;
    const readyUntil = Date.now() + 12000;
    while (Date.now() < readyUntil && !stopped()) {
      if (!await stillInUse()) return result(false, '当前焦点已变化或任务已停止');
      if (current?.state === 'blocked' || current?.state === 'different-window' ||
          (current?.state === 'feed' && current.item !== previous)) {
        return result(false, '等待滚动动作时页面已变化');
      }
      if (current?.state === 'feed' && current.swiperId) {
        forward = (await advertisedActions(inspector, windowId, DOUYIN, current.swiperId, 'Swiper'))?.scrollForward;
        if (forward) break;
      }
      // A video ID may be visible before the Swiper restores its actions.
      // Wait with read-only queries; never replay the previous scroll.
      await delay(320);
      if (!stopped() && Date.now() < readyUntil) current = await read();
    }
    if (!forward) return result(false, '推荐流当前未公开可调用的向前滚动动作');
    if (!await stillInUse()) return result(false, '当前焦点已变化或任务已停止');
    attempted++;
    const action = await inspector(' ' + current.swiperId + ' ' + forward);
    if (!action.ok || /^(?:error\s*:|permission denied)/im.test(action.output || '')) {
      return result(false, action.error || '无障碍滚动未获确认');
    }
    let next;
    const verifyUntil = Date.now() + 5200;
    while (Date.now() < verifyUntil && !stopped()) {
      if (!await stillInUse()) return result(false, '滚动后发现当前焦点已变化');
      const observed = await read();
      if (observed?.state === 'blocked' || observed?.state === 'different-window') break;
      if (observed?.state === 'feed' && observed.item !== previous) {
        next = observed;
        break;
      }
      await delay(130);
    }
    if (!next || !await stillInUse()) return result(false, '未能在焦点保持时确认换到新视频');
    current = next;
    verified++;
  }
  return { ...result(true), unchangedFocus: true };
}

const backgroundActions = {
  ACCESSIBILITY_ACTION_SCROLL_FORWARD: 'scrollForward',
  ACCESSIBILITY_ACTION_SCROLL_BACKWARD: 'scrollBackward',
  ACCESSIBILITY_ACTION_CLICK: 'click',
};

async function advertisedActions(inspector, windowId, bundle, nodeId, type) {
  const detail = await inspector(' ' + nodeId);
  const lines = detail.ok ? detail.output.split(/\r?\n/).map(line => line.trim()) : [];
  const field = key => lines.find(line => line.startsWith('| ' + key + ':'))?.split(':').slice(1).join(':').trim();
  if (!lines.includes('WinId: ' + windowId) || !lines.includes('bundleName:' + bundle) ||
      field('component type') !== type || field('ID') !== nodeId || field('visible') !== 'true') return null;
  const actions = {};
  for (const match of (field('support action') || '').matchAll(/(?:^|,)\s*(ACCESSIBILITY_ACTION_[A-Z_]+):\s*(\d{1,3})(?=,|$)/g)) {
    const name = backgroundActions[match[1]];
    if (name) actions[name] = match[2];
  }
  return actions;
}

const backgroundSnapshots = new Map();
function backgroundContext(port, { bundle, windowId }, options) {
  if (typeof windowId !== 'string' || !/^\d{1,10}$/.test(windowId) ||
      typeof bundle !== 'string' || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(bundle)) return null;
  const opts = { ...options, commandTimeoutMs: 3500 };
  const inspector = (args = '') => runShell(port,
    `hidumper -s WindowManagerService -a "-w ${windowId} -accessibility${args}"`, opts);
  return { inspector, opts };
}

async function backgroundTree(inspector, bundle, windowId) {
  const result = await inspector();
  if (!result.ok) return null;
  const lines = result.output.split(/\r?\n/);
  const start = lines.findIndex(line => /^\s*\|-> /.test(line));
  if (start < 0) return null;
  const header = lines.slice(0, start).map(line => line.trim());
  if (!header.includes('WinId: ' + windowId) || !header.includes('bundleName:' + bundle) ||
      !header.includes('IsVisible: true')) return null;
  const stack = [], nodes = [];
  for (const line of lines.slice(start)) {
    const header = /^( *)\|-> (\S+) childSize:\d+\s*$/.exec(line);
    if (header) {
      const depth = header[1].length;
      while (stack.length && stack.at(-1).depth >= depth) stack.pop();
      const node = { depth, type:header[2], parent:stack.at(-1) };
      stack.push(node);
      nodes.push(node);
      continue;
    }
    const attr = /^\s*\| (ID|compid|text|accessibilityText|visible|clickable|scrollable|left|top|width|height):\s*(.*)$/.exec(line);
    if (attr && stack.length) stack.at(-1)[attr[1]] = attr[2].trim();
  }
  return nodes.filter(node => node.visible === '1' && /^\d{1,19}$/.test(node.ID || '') && withinNativeViewport(node));
}

function nativeRect(node) {
  const values = [node.left,node.top,node.width,node.height];
  if (values.some(value=>typeof value !== 'string' || value === '')) return null;
  const [x,y,w,h] = values.map(Number);
  return [x,y,w,h].every(Number.isFinite) ? [x,y,x+w,y+h] : null;
}

function withinNativeViewport(node) {
  const own = nativeRect(node);
  if (!own) return true;
  let [l,t,r,b] = own;
  for (let parent=node.parent; parent; parent=parent.parent) {
    if (parent.visible === '0') return false;
    if (parent.parent && parent.scrollable !== '1') continue;
    const bounds = nativeRect(parent);
    if (!bounds) continue;
    l=Math.max(l,bounds[0]); t=Math.max(t,bounds[1]);
    r=Math.min(r,bounds[2]); b=Math.min(b,bounds[3]);
  }
  return r>l && b>t;
}

function nodeIdentity(node) {
  return JSON.stringify([node.type, node.compid || '', node.parent?.compid || '', node.text || '', node.accessibilityText || '']);
}

async function inspectBackground(port, params, options) {
  const { windowId, bundle, nodeId } = params;
  const scope = backgroundContext(port, params, options);
  if (!scope) return { ok:false, error:'需要后台窗口编号和应用包名' };
  const nodes = await backgroundTree(scope.inspector, bundle, windowId);
  if (!nodes) return { ok:false, error:'窗口未公开可读取的原生控件树' };
  if (nodeId === undefined) {
    const query = typeof params.find === 'string' ? params.find.toLowerCase() : '';
    const matching = nodes.filter(n => query
      ? [n.type,n.compid,n.text,n.accessibilityText].some(t => t?.toLowerCase().includes(query))
      : n.scrollable === '1' || n.clickable === '1');
    const key = typeof params.limit === 'number' && Number.isInteger(params.limit) ? params.limit : 25;
    const limit = Math.max(1, Math.min(key, 50));
    return { ok:true, matched:matching.length, nodes:matching.slice(0,limit).map(n=>({
      nodeId:n.ID, type:n.type, key:n.compid, label:(n.text || n.accessibilityText || '').slice(0,130),
    })) };
  }
  const matches = nodes.filter(node => node.ID === nodeId);
  if (matches.length !== 1) return { ok:false, error:'控件不存在或不唯一' };
  const node = matches[0];
  const actions = await advertisedActions(scope.inspector,windowId,bundle,node.ID,node.type);
  if (!actions) return { ok:false, error:'控件没有可验证的动作清单' };
  const snapshotId = crypto.randomUUID();
  if (backgroundSnapshots.size >= 32) backgroundSnapshots.delete(backgroundSnapshots.keys().next().value);
  backgroundSnapshots.set(snapshotId,{port,bundle,windowId,nodeId,identity:nodeIdentity(node),at:Date.now()});
  return {ok:true,snapshotId, actions:Object.keys(actions), nodeId, type:node.type};
}

async function actBackground(port, params, options) {
  const { bundle, windowId, nodeId, snapshotId, action, expectText } = params;
  const scope = backgroundContext(port, params, options);
  const planned = backgroundSnapshots.get(snapshotId);
  if (!scope || !planned || planned.port !== port || planned.bundle !== bundle || planned.windowId !== windowId ||
      planned.nodeId !== nodeId || Date.now()-planned.at > 20000) return { ok:false,error:'请重新读取指定控件的动作' };
  if (!Object.values(backgroundActions).includes(action) || (action === 'click' && !expectText) ||
      (expectText !== undefined && (typeof expectText !== 'string' || !expectText.trim()))) {
    return { ok:false,error:'请选择已公布的动作。点击需要指定预期出现的文字' };
  }
  const focus = (await focusedWindow(port,scope.opts))?.id;
  if (!focus || focus === windowId) return { ok:false,error:'指定窗口须保持非焦点状态' };
  const sameFocus = async () => !scope.opts.cancelled?.() && (await focusedWindow(port,scope.opts))?.id === focus;
  const read = () => backgroundTree(scope.inspector,bundle,windowId);
  const before = await read();
  const matches = before?.filter(n=>n.ID===nodeId) || [];
  if (matches.length !== 1 || nodeIdentity(matches[0]) !== planned.identity) return { ok:false,error:'控件已变化，请重新观察' };
  const dialogs = before.filter(n=>/^(dialog|alertDialog)$/i.test(n.type));
  if (dialogs.length) {
    let owner = matches[0];
    while (owner && owner !== dialogs[0]) owner = owner.parent;
    if (dialogs.length !== 1 || !owner) return {ok:false,error:'目标控件被弹窗覆盖，请先观察弹窗'};
  }
  const present = nodes => nodes.some(n=>n.text===expectText || n.accessibilityText===expectText);
  if (expectText && present(before)) return {ok:true,attempted:0,verified:0,observed:'预期文字已可见'};
  function content(nodes) {
    return JSON.stringify(nodes.filter(n=>{
      for (let parent=n.parent; parent; parent=parent.parent) if (parent.ID===nodeId) return true;
      return false;
    }).filter(n=>n.text || n.accessibilityText || n.compid).map(nodeIdentity));
  }
  const oldContent = expectText ? '' : content(before);
  if (!expectText && oldContent === '[]') return {ok:false,error:'该控件没有可比较内容。请指定预期出现的文字'};
  const code = (await advertisedActions(scope.inspector,windowId,bundle,nodeId,matches[0].type))?.[action];
  if (!code || !await sameFocus()) return {ok:false,error:'动作不可用或前台窗口已变化'};
  if (Date.now() - planned.at > 20000 || !backgroundSnapshots.delete(snapshotId)) {
    return { ok:false,error:'控件快照已用过或过期，请重新观察' };
  }
  const applied = await scope.inspector(' '+nodeId+' '+code);
  const fail = error => ({ok:false,attempted:1,verified:0,error});
  if (!applied.ok || /^(?:error\s*:|permission denied)/im.test(applied.output || '')) return fail('动作结果未确认，请先观察');
  const until = Date.now()+4800;
  while (Date.now()<until) {
    if (!await sameFocus()) return fail('前台窗口已变化或任务停止');
    const after = await read();
    if (!after) return fail('目标窗口无法读取');
    const currentContent = expectText ? '' : content(after);
    if ((expectText ? present(after) : currentContent !== '[]' && oldContent !== currentContent) && await sameFocus()) {
      return {ok:true,attempted:1,verified:1,observed:expectText ? '预期文字出现' : '目标控件内的可见内容已变化',unchangedFocus:true};
    }
    await delay(180);
  }
  return fail('后台动作已发出，未确认预期变化。请重新观察后处理');
}

function sendJson(response, status, body) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(text);
}

/*
 * 本机无线调试端口自动发现（2026-12-07）。
 *
 * 【为什么要有它】端侧 hdcd 的 TCP 端口**每次开关无线调试都会变**，用户不可能自己记。
 * 旧实现只走原生桥（网页回调注入 + 原生 fork toybox），任一环失效就查不到；这里在宿主
 * 侧直接做：
 *   1) 执行 `toybox netstat -lnt` 取出所有 LISTEN 端口（**不再要求 0.0.0.0**：真机上
 *      hdcd 可能绑在回环或 Wi-Fi 地址上，正是旧逻辑查不到的根因之一）；
 *   2) 对每个候选端口做一次**最小 hdc 握手**（发 AUTH_NONE 握手帧、等回帧头 "HW"）
 *      ⇒ 只有真正的 hdcd 会应答，不会把 DSH 宿主(3120/3121) 之类的监听误认成调试端口；
 *   3) 返回第一个通过握手的端口。
 * 全程只连 127.0.0.1，不读凭据、不写日志中的端口以外信息。
 */

/** 执行 toybox netstat -lnt，返回 stdout；失败返回空串。 */
function readListenTable(timeoutMs) {
  const candidates = [
    { file: '/bin/toybox', args: ['netstat', '-lnt'] },
    { file: '/system/bin/toybox', args: ['netstat', '-lnt'] },
    { file: 'toybox', args: ['netstat', '-lnt'] },
  ];
  return new Promise((resolve) => {
    let index = 0;
    const attempt = () => {
      if (index >= candidates.length) { resolve(''); return; }
      const item = candidates[index++];
      let output = '';
      let settled = false;
      const child = spawn(item.file, item.args, { stdio: ['ignore', 'pipe', 'ignore'] });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
        attempt();
      }, timeoutMs);
      child.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        attempt();
      });
      child.stdout.on('data', (chunk) => { if (output.length < 65536) output += chunk.toString('utf8'); });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0 && output.length > 0) resolve(output);
        else attempt();
      });
    };
    attempt();
  });
}

/** 从 netstat 文本里取所有 LISTEN 端口（任意本地地址形式，去重保序）。 */
function parseListenPorts(text) {
  const seen = new Set();
  const ports = [];
  const re = /\btcp6?\s+\d+\s+\d+\s+(\S+)\s+\S+\s+LISTEN\b/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    const local = match[1];
    const colon = local.lastIndexOf(':');
    if (colon <= 0) continue;
    const value = Number(local.slice(colon + 1));
    if (!Number.isInteger(value) || value < 1 || value > 65535 || seen.has(value)) continue;
    seen.add(value);
    ports.push(value);
  }
  return ports;
}

/** 对一个候选端口做最小 hdc 握手：回帧头必须是 "HW"。 */
function probeHdcPort(port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (socket !== null) socket.destroy(); } catch (e) { /* ignore */ }
      resolve(ok);
    };
    const sessionId = crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff;
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      socket = net.connect({ host: '127.0.0.1', port }, () => {
        const handshake = encodeHandshake({
          banner: 'OHOS HDC',
          authType: AUTH_NONE,
          sessionId,
          connectKey: `dshm-discover:${port}`,
          buf: tlv('authtype', '1'),
          version: VERSION,
        });
        try { socket.write(makeFrame(1, HANDSHAKE_CMD, handshake)); } catch (e) { finish(false); }
      });
      socket.on('data', (chunk) => finish(chunk.length >= 2 && chunk.subarray(0, 2).toString('latin1') === 'HW'));
      socket.on('error', () => finish(false));
      socket.on('close', () => finish(false));
    } catch (e) {
      finish(false);
    }
  });
}

/**
 * 自动发现本机无线调试端口。
 * @returns {Promise<{ok:boolean, port?:number, stage:number, candidates?:number}>}
 *   stage 30 = 找到；31 = 无监听候选或全部未通过握手。
 */
/** 回环连通探测（50ms 超时）：只判定端口是否开着，不做任何握手。 */
function probeLoopbackPort(port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (socket !== null) socket.destroy(); } catch (e) { /* ignore */ }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      socket = net.connect({ host: '127.0.0.1', port });
      socket.on('connect', () => finish(true));
      socket.on('error', () => finish(false));
    } catch (e) {
      finish(false);
    }
  });
}

/**
 * 回环端口扫描 + hdc 握手识别（2026-12-07 真机结论：应用沙箱里
 * `/proc/net/tcp` EACCES、`toybox netstat` 只输出表头并 exit 1 ⇒ 只能主动扫）。
 *
 * 端口按 **65535 → 1024 倒序**扫描（无线调试端口是随机高端口），一旦某个端口
 * 连上并完成最小 hdc 握手就立即结束，不再扫剩下的。总预算 9s；失败返回 port=0。
 */
function scanAndIdentifyHdc(options) {
  const opts = options || {};
  const concurrency = Number.isFinite(opts.concurrency) ? opts.concurrency : 256;
  const connectTimeoutMs = Number.isFinite(opts.connectTimeoutMs) ? opts.connectTimeoutMs : 120;
  const probeTimeoutMs = Number.isFinite(opts.probeTimeoutMs) ? opts.probeTimeoutMs : 600;
  const budgetMs = Number.isFinite(opts.budgetMs) ? opts.budgetMs : 9000;
  const minPort = 1024;
  return new Promise((resolve) => {
    let finished = false;
    let next = 65535;
    let active = 0;
    let scanned = 0;
    let candidates = 0;
    const finish = (port) => {
      if (finished) return;
      finished = true;
      clearTimeout(budget);
      resolve({ port, scanned, candidates });
    };
    const budget = setTimeout(() => finish(0), budgetMs);
    const pump = () => {
      while (!finished && active < concurrency && next >= minPort) {
        const port = next--;
        active += 1;
        scanned += 1;
        probeLoopbackPort(port, connectTimeoutMs).then((ok) => {
          active -= 1;
          if (ok) {
            candidates += 1;
            void probeHdcPort(port, probeTimeoutMs).then((hit) => { if (hit) finish(port); });
          }
          if (!finished) {
            if (next < minPort && active === 0) finish(0);
            else pump();
          }
        });
      }
    };
    pump();
  });
}

async function discoverDebugPort(options) {
  const opts = options || {};
  /* 1) 快路径：能跑 netstat 时直接按表定位（PC 等权限较宽的场合）。 */
  const table = await readListenTable(Number.isFinite(opts.tableTimeoutMs) ? opts.tableTimeoutMs : 1500);
  const ports = parseListenPorts(table);
  for (const port of ports) {
    if (await probeHdcPort(port, Number.isFinite(opts.probeTimeoutMs) ? opts.probeTimeoutMs : 800)) {
      return { ok: true, port, stage: 30, candidates: ports.length };
    }
  }
  /* 2) 主路径：回环扫描 + hdc 握手识别（应用沙箱里唯一可用的发现方式）。 */
  const scan = await scanAndIdentifyHdc(opts);
  if (scan.port > 0) {
    return { ok: true, port: scan.port, stage: 30, candidates: scan.candidates };
  }
  return { ok: false, stage: 31, candidates: scan.candidates };
}

/**
 * 注册 /dshm-device-control/auth。
 * 只接受本机回环页面的 POST，body 只允许 { port }。
 */
function registerDeviceControl(ctx, options) {
  const opts = options || {};
  const home = typeof opts.home === 'string' && opts.home.length > 0 ? opts.home : '';
  const keyDir = path.join(home || os.tmpdir(), 'device-control', 'hdc');
  const portFile = path.join(home || os.tmpdir(), 'device-control', 'port');
  const settingsFile = path.join(home || os.tmpdir(), 'device-control', 'settings.json');
  const launchCache = new Map();
  const uiSession = createUiSession();
  let settings = { draftPort: 0, publicPort: 8798, autoReconnect: false };
  let reconnecting = false;
  let authEpoch = 0;
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    settings = {
      draftPort: Number.isInteger(saved.draftPort) && saved.draftPort > 0 && saved.draftPort <= 65535 ? saved.draftPort : 0,
      autoReconnect: saved.autoReconnect === true,
      publicPort: Number.isInteger(saved.publicPort) && saved.publicPort > 0 && saved.publicPort <= 65535 ? saved.publicPort : 8798,
    };
  } catch {}
  const saveSettings = () => {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile + '.tmp', JSON.stringify(settings), { mode: 0o600 });
    fs.renameSync(settingsFile + '.tmp', settingsFile);
  };
  const rememberPort = (port) => {
    try {
      fs.mkdirSync(path.dirname(portFile), { recursive: true });
      fs.writeFileSync(portFile, String(port), { mode: 0o600 });
    } catch (e) { /* 端口缓存失败不影响本次调用 */ }
  };
  const savedPort = () => {
    try {
      const value = Number(fs.readFileSync(portFile, 'utf8').trim());
      return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : 0;
    } catch (e) { return 0; }
  };
  const diag = typeof opts.diag === 'function' ? opts.diag : () => {};
  try {
    if (!ctx || !ctx.webServer || typeof ctx.webServer.register !== 'function') {
      diag('设备操控：ctx.webServer 不可用，跳过注册');
      return null;
    }
    ctx.webServer.register({
      kind: 'exact', path: '/dshm-device-control/state', auth: 'required',
      handler: async (request, response) => {
        const host = String(request.headers.host || '');
        if (!/^127\.0\.0\.1:\d+$/.test(host)
          || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request.socket.remoteAddress)
          || (request.headers.origin && request.headers.origin !== `http://${host}`)
          || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
          sendJson(response, 403, { ok: false, error: 'forbidden' }); return;
        }
        if (request.method === 'POST') {
          if (request.headers.origin !== `http://${host}` || !String(request.headers['content-type'] || '').startsWith('application/json')) {
            sendJson(response, 403, { ok: false, error: 'forbidden' }); return;
          }
          try {
            let body = '';
            for await (const chunk of request) {
              body += chunk.toString('utf8');
              if (Buffer.byteLength(body) > 1024) { sendJson(response, 413, { ok: false }); return; }
            }
            const parsed = JSON.parse(body || '{}');
            const next = { ...settings };
            if (typeof parsed.autoReconnect === 'boolean') next.autoReconnect = parsed.autoReconnect;
            if (Number.isInteger(parsed.publicPort) && parsed.publicPort > 0 && parsed.publicPort <= 65535) next.publicPort = parsed.publicPort;
            if (Number.isInteger(parsed.draftPort) && parsed.draftPort >= 0 && parsed.draftPort <= 65535) next.draftPort = parsed.draftPort;
            const prior = settings;
            settings = next;
            try { saveSettings(); } catch (error) { settings = prior; throw error; }
            if (prior.autoReconnect && !settings.autoReconnect) authEpoch++;
            if (prior.draftPort !== next.draftPort || (prior.autoReconnect && !next.autoReconnect)) uiSession.close();
          } catch {
            sendJson(response, 500, { ok: false, error: '连接设置保存失败，请重试' }); return;
          }
        } else if (request.method !== 'GET') {
          sendJson(response, 405, { ok: false }); return;
        }
        const port = savedPort();
        sendJson(response, 200, { ok: true, ...settings, port, authenticated: uiSession.connected(port), reconnecting });
      },
    });
    ctx.webServer.register({
      kind: 'exact',
      path: '/dshm-device-control/auth',
      auth: 'anonymous',
      handler: async (request, response) => {
        try {
          const host = request.headers.host || '';
          if (!/^127\.0\.0\.1:\d+$/.test(host)) { sendJson(response, 403, { ok: false, error: 'forbidden' }); return; }
          if (!['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request.socket.remoteAddress)) {
            sendJson(response, 403, { ok: false, error: 'forbidden' });
            return;
          }
          if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method' }); return; }
          if (!String(request.headers['content-type'] || '').startsWith('application/json')) {
            sendJson(response, 415, { ok: false, error: 'content-type' });
            return;
          }
          let body = '';
          for await (const chunk of request) {
            body += chunk.toString('utf8');
            if (Buffer.byteLength(body) > 1024) { sendJson(response, 413, { ok: false, error: 'body too large' }); return; }
          }
          let parsed;
          try { parsed = JSON.parse(body || '{}'); } catch (e) { sendJson(response, 400, { ok: false, error: 'bad json' }); return; }
          const port = Number(parsed.port);
          if (!Number.isInteger(port) || port < 1 || port > 65535) {
            sendJson(response, 400, { ok: false, error: 'invalid port' });
            return;
          }
          diag(`设备操控：开始 HDC 授权认证 127.0.0.1:${port}`);
          const result = await uiSession.acquire(port, { keyDir, timeoutMs: DEFAULT_TIMEOUT_MS });
          if (result.ok) {
            rememberPort(port);
            settings.draftPort = port;
            try { saveSettings(); } catch {}
          }
          diag(`设备操控：认证结果 ok=${result.ok} stage=${result.stage}${result.ok ? '' : ' error=' + result.error}`);
            sendJson(response, result.ok ? 200 : 502, result.ok ? { ok: true, stage: 'ok' } : result);
        } catch (error) {
          sendJson(response, 500, { ok: false, error: String(error && error.message ? error.message : error) });
        }
      },
    });
    /*
     * 本机无线调试端口发现（2026-12-07）：宿主侧 netstat + hdc 握手识别。
     * 与 /auth 同口径：只接受本机回环页面的 POST，不接收参数、不落任何凭据。
     */
    ctx.webServer.register({
      kind: 'exact',
      path: '/dshm-device-control/discover',
      auth: 'anonymous',
      handler: async (request, response) => {
        try {
          const host = request.headers.host || '';
          if (!/^127\.0\.0\.1:\d+$/.test(host)
              || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request.socket.remoteAddress)
              || (request.headers.origin && request.headers.origin !== `http://${host}`)
              || ['cross-site', 'same-site'].includes(request.headers['sec-fetch-site'])) {
            sendJson(response, 403, { ok: false, error: 'forbidden' }); return;
          }
          if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method' }); return; }
          const result = await discoverDebugPort({});
          diag(`设备操控：端口发现 ok=${result.ok} stage=${result.stage} candidates=${result.candidates === undefined ? '?' : result.candidates} port=${result.ok ? result.port : 0}`);
          sendJson(response, 200, result);
        } catch (error) {
          sendJson(response, 500, { ok: false, stage: 31, error: String(error && error.message ? error.message : error) });
        }
      },
    });
    /*
     * 受控命令执行（观察/点击/输入的基础）：只允许结构化调试命令前缀，
     * 且禁止 shell 组合符，避免页面注入任意 shell。
     */
    const ALLOWED_PREFIXES = ['uitest ', 'snapshot_display ', 'aa ', 'bm ', 'toybox ', 'echo ', 'id'];
    ctx.webServer.register({
      kind: 'exact',
      path: '/dshm-device-control/exec',
      auth: 'anonymous',
      handler: async (request, response) => {
        try {
          const host = request.headers.host || '';
          if (!/^127\.0\.0\.1:\d+$/.test(host)
              || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request.socket.remoteAddress)) {
            sendJson(response, 403, { ok: false, error: 'forbidden' });
            return;
          }
          if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method' }); return; }
          if (!String(request.headers['content-type'] || '').startsWith('application/json')) {
            sendJson(response, 415, { ok: false, error: 'content-type' });
            return;
          }
          let body = '';
          for await (const chunk of request) {
            body += chunk.toString('utf8');
            if (Buffer.byteLength(body) > 4096) { sendJson(response, 413, { ok: false, error: 'body too large' }); return; }
          }
          let parsed;
          try { parsed = JSON.parse(body || '{}'); } catch (e) { sendJson(response, 400, { ok: false, error: 'bad json' }); return; }
          const requestedPort = Number(parsed.port);
          const port = Number.isInteger(requestedPort) && requestedPort >= 1 && requestedPort <= 65535
            ? requestedPort : savedPort();
          const command = typeof parsed.command === 'string' ? parsed.command.trim() : '';
          if (port === 0) { sendJson(response, 400, { ok: false, error: '请先在“操控设备”完成端口确认或授权连接' }); return; }
          if (!ALLOWED_PREFIXES.some((prefix) => command === prefix.trim() || command.startsWith(prefix))) {
            sendJson(response, 400, { ok: false, error: 'command not allowed' });
            return;
          }
          if (/[;&|`$<>]/.test(command)) { sendJson(response, 400, { ok: false, error: 'command not allowed' }); return; }
          diag(`设备操控：执行 ${command.slice(0, 80)}`);
          const result = await runShell(port, command, { keyDir, timeoutMs: DEFAULT_TIMEOUT_MS, commandTimeoutMs: 30000 });
          sendJson(response, result.ok ? 200 : 502, result);
        } catch (error) {
          sendJson(response, 500, { ok: false, error: String(error && error.message ? error.message : error) });
        }
      },
    });
    /*
     * 结构化工具入口：{ port, action, ...params }。
     * 只在本机回环页面可用；具体动作全部走受控命令。
     */
    ctx.webServer.register({
      kind: 'exact',
      path: '/dshm-device-control/tool',
      auth: 'anonymous',
      handler: async (request, response) => {
        try {
          const host = request.headers.host || '';
          if (!/^127\.0\.0\.1:\d+$/.test(host)
              || !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(request.socket.remoteAddress)) {
            sendJson(response, 403, { ok: false, error: 'forbidden' });
            return;
          }
          if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'method' }); return; }
          if (!String(request.headers['content-type'] || '').startsWith('application/json')) {
            sendJson(response, 415, { ok: false, error: 'content-type' });
            return;
          }
          let body = '';
          for await (const chunk of request) {
            body += chunk.toString('utf8');
            if (Buffer.byteLength(body) > 16384) { sendJson(response, 413, { ok: false, error: 'body too large' }); return; }
          }
          let parsed;
          try { parsed = JSON.parse(body || '{}'); } catch (e) { sendJson(response, 400, { ok: false, error: 'bad json' }); return; }
          const requestedPort = Number(parsed.port);
          const port = Number.isInteger(requestedPort) && requestedPort >= 1 && requestedPort <= 65535
            ? requestedPort : savedPort();
          if (port === 0) { sendJson(response, 400, { ok: false, error: '请先在“操控设备”完成端口确认或授权连接' }); return; }
          // Legacy callers still need their own HDC handshake. Only the local
          // tool plugin carrying the host credential may reuse panel approval.
          const proof = request.headers['x-dshm-ui-session'];
          if (proof !== undefined) {
            let expected = '';
            try { expected = JSON.parse(fs.readFileSync(path.join(home, 'host-ready.json'), 'utf8')).token; } catch {}
            if (typeof expected !== 'string' || !expected || typeof proof !== 'string' ||
                Buffer.byteLength(proof) !== Buffer.byteLength(expected) ||
                !crypto.timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) {
              sendJson(response, 403, { ok: false, error: '宿主会话凭据无效' }); return;
            }
          }
          const options = { keyDir, launchCache, uiSession: proof ? uiSession : undefined,
            interactive: false, timeoutMs: TOOL_AUTH_TIMEOUT_MS, commandTimeoutMs: 30000,
            cancelled: () => response.destroyed === true };
          let result;
          switch (parsed.action) {
            case 'observe':
              result = await observe(port, { ...options, allWindows: parsed.allWindows === true,
                windowId: parsed.windowId, bundle: parsed.bundle,
                snapshotId: typeof parsed.snapshotId === 'string' ? parsed.snapshotId : '' });
              break;
            case 'tap':
              result = await tap(port, parsed, options);
              break;
            case 'swipe':
              result = await swipe(port, parsed, options);
              break;
            case 'key':
              result = await key(port, parsed.name, options);
              break;
            case 'input':
              result = await inputText(port, parsed.text, options);
              break;
            case 'launch':
              result = await launch(port, parsed.bundle, parsed.ability, options);
              break;
            case 'browse_feed':
              result = proof ? await browseFeed(port, parsed, options) : { ok: false, error: '缺少宿主会话凭据' };
              break;
            case 'browse_background':
              result = proof ? await browseBackground(port, parsed, options) : { ok:false, error:'缺少宿主会话凭据' };
              break;
            case 'inspect_background':
              result = proof ? await inspectBackground(port, parsed, options) : { ok:false,error:'缺少宿主会话凭据' };
              break;
            case 'act_background':
              result = proof ? await actBackground(port, { ...parsed, action:parsed.accessibilityAction }, options)
                : { ok:false,error:'缺少宿主会话凭据' };
              break;
            default:
              result = { ok: false, error: 'unknown action' };
          }
          if (result.ok) rememberPort(port);
          sendJson(response, result.ok ? 200 : 502, result);
        } catch (error) {
          sendJson(response, 500, { ok: false, error: String(error && error.message ? error.message : error) });
        }
      },
    });
    if (settings.autoReconnect && savedPort() > 0) {
      reconnecting = true;
      const revision = authEpoch;
      const port = savedPort();
      void uiSession.acquire(port, { keyDir, interactive: false, timeoutMs: TOOL_AUTH_TIMEOUT_MS }).then((result) => {
        if (result.ok && (revision !== authEpoch || !settings.autoReconnect)) result.connection.close();
      }).catch(() => {}).finally(() => { reconnecting = false; });
    }
    return { keyDir };
  } catch (error) {
    diag('设备操控：注册失败 ' + String(error && error.message ? error.message : error));
    return null;
  }
}

module.exports = {
  registerDeviceControl, authenticate, runShell, createUiSession,
  observe, tap, swipe, key, inputText, launch, browseFeed, browseBackground, inspectBackground, actBackground,
  /* 供门禁/宿主自检直接调用（2026-12-07 无线调试端口发现）。 */
  discoverDebugPort, probeHdcPort, scanAndIdentifyHdc,
};
