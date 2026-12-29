#!/usr/bin/env node
/** 在内存中执行真实消息投影，验证用户附件只保留允许呈现的字段。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { SessionActivity } from './lib/mobile-session-activity.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const hub = read('appstate/src/main/ets/store/SessionHub.ets');
const model = read('appstate/src/main/ets/model/Trajectory.ets');
const replies = read('appstate/src/main/ets/model/QuestionReply.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const events = read('dshcompat/src/main/ets/RemoteEvents.ets');
const schemas = read('dshcompat/src/main/ets/EventShape.ets');
assert.match(read('appstate/src/main/ets/Index.ets'), /export type \{\s*MessageAttachment,/);

function extract(source, name) {
  const found = source.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'));
  assert.ok(found, '缺少函数 ' + name);
  return found[0];
}
function extractMethod(source, name) {
  const found = source.match(new RegExp('^  (?:private )?(?:async )?' + name + '\\([\\s\\S]*?^  \\}', 'm'));
  assert.ok(found, '缺少方法 ' + name);
  return found[0];
}
function extractConst(source, name) {
  const found = source.match(new RegExp('^const ' + name + ': number = [^;]+;', 'm'));
  assert.ok(found, '缺少常量 ' + name);
  return found[0];
}
async function verify(source, trajectory) {
  let now = 1000000;
  const parts = [
    read('appstate/src/main/ets/model/AttachmentPreview.ets'),
    json,
    replies.replace(/^import .*$/gm, ''),
    ...['makeItem', 'mergeTrajectoryItem'].map(n => extract(trajectory, n)),
    ...['isUserAuthoredEvent', 'isSystemAuthoredEvent', 'isConversationVisibleEvent'].map(n => extract(events, n)),
    extract(schemas, 'slotBinding'),
    ...['projectWireRecord', 'resolveSlot', 'isReasoningBlock', 'isToolCallBlock', 'asText',
      'submittedPlanOf', 'messageAttachment', 'attachmentLeaf', 'splitBlocks', 'textFromBlocks'].map(n => extract(source, n)),
    extractConst(source, 'SESSION_IMAGE_CACHE_TTL_MS'),
    extractConst(source, 'SESSION_IMAGE_CACHE_MAX_ENTRIES'),
    extractConst(source, 'SESSION_IMAGE_CACHE_MAX_CHARS'),
    'const SESSION_DOCUMENT_REFS = new WeakMap();',
    'const SESSION_IMAGE_REFS = new WeakMap();',
    'class SessionImageReader {',
    source.match(/^  private readonly projectQueueAttachment =[\s\S]*?;/m)[0],
    '  sessionImageScope = undefined;',
    '  sessionImageCache = new Map();',
    '  sessionImageCacheOrder = [];',
    '  sessionImageCacheChars = 0;',
    '  sessionImagePending = new Map();',
    ...['invalidateSessionImageCache', 'ensureSessionImageScope', 'sessionImageContextCurrent',
      'sessionImageScopeCurrent', 'sessionImageOwned', 'sessionImageCacheKey', 'pruneSessionImageCache',
      'touchSessionImageCache', 'removeSessionImageCacheKey', 'storeSessionImageCache',
      'fetchSessionImageThumbnail', 'readSessionImage', 'loadSessionImage', 'peekSessionThumbnail',
      'queuedImage', 'loadQueuedThumbnail', 'loadCheckedImage'].map(n => extractMethod(source, n)),
    '}',
    '({ projectWireRecord, mergeTrajectoryItem, makeItem, SessionImageReader, SESSION_IMAGE_REFS, SESSION_DOCUMENT_REFS })'
  ];
  const { projectWireRecord, mergeTrajectoryItem, makeItem, SessionImageReader, SESSION_IMAGE_REFS: imageRefs,
    SESSION_DOCUMENT_REFS: documentRefs } = runInNewContext(
    stripTypeScriptTypes(parts.join('\n').replaceAll('export ', '')), {
      WeakMap, Map, Date: { now: () => now }, ToolState: { PENDING: 'pending' }, Speaker: { USER: 'user', ASSISTANT: 'assistant' },
      TrajectoryKind: { MESSAGE: 'message' }, ContentSlot: { CONTENT_BLOCKS: 'content', MODEL: 'model' },
      EventFamily: { TOOL: 'tool', SUBAGENT: 'subagent', GOAL: 'goal', JOB: 'job',
        DELIVERABLE: 'deliverable', ERROR: 'error' },
      classifyEventType: () => 'message', familyKind: family => family, isAuditEventType: () => false,
      eventShapeOf: type => ({ standalone: true,
        slots: [{ slot: 'content', path: type === 'user/message' ? 'content' : 'message.content' }] })
    });
  const user = content => projectWireRecord({ type: 'event', event: { type: 'user/message', seq: 7,
    data: { source: { kind: 'user' }, content } } });
  const text = value => ({ type: 'text', text: value });
  const marker = 'private-marker';
  const file = { type: 'file', attachment: { attachmentId: 'sha256:' + marker, name: 'C:\\private-marker\\报告.pdf',
    path: '/private-marker/report', bytes: 1234, data: marker }, receiptId: marker, text: marker };
  const image = { type: 'image', attachment: { attachmentId: marker, name: '/private-marker/图.png',
    mediaType: 'image/png', bytes: 321, width: 2, height: 3, previewUri: marker }, data: marker };
  const mixed = user([text('开头'), file, text('中间'), image, text('末尾')]);
  assert.equal(mixed.userText, '开头\n中间\n末尾');
  assert.deepEqual(JSON.parse(JSON.stringify(mixed.userAttachments)), [
    { kind: 'file', name: '报告.pdf', bytes: 1234, mediaType: '' },
    { kind: 'image', name: '图.png', bytes: 321, mediaType: 'image/png' }
  ]);
  assert.equal(mixed.assistantImages, undefined);
  assert.doesNotMatch(JSON.stringify(mixed), /private-marker|\[file\]|\[image\]|attachmentId|receiptId|previewUri|data:/);
  assert.match(mixed.body, /开头[\s\S]+报告\.pdf[\s\S]+中间[\s\S]+图\.png[\s\S]+末尾/, '未使用结构化附件的视图仍应显示正文');
  for (const content of [[file], file]) {
    const only = user(content);
    assert.equal(only.userText, '');
    assert.ok(only.body.length > 0);
    assert.doesNotMatch(JSON.stringify(only), /private-marker/);
  }
  const anonymous = user([{ type: 'file', attachment: { attachmentId: marker } },
    { type: 'image', data: marker, receiptId: marker }]);
  assert.equal(anonymous.userText, '');
  assert.equal(anonymous.userAttachments[0].kind, 'file');
  assert.equal(anonymous.userAttachments[1].kind, 'image');
  assert.doesNotMatch(JSON.stringify(anonymous), /private-marker/);
  const imageId = 'sha256:' + '0123456789abcdef'.repeat(4);
  const pngData = 'iVBORw0KGgo=';
  const persistent = user([{ type: 'image', attachment: { attachmentId: imageId,
    name: 'C:\\private-marker\\图.png', mediaType: 'image/png', bytes: 8, width: 2, height: 3,
    originalDimensions: { width: 4, height: 6 } }, data: marker }]);
  const reference = persistent.userAttachments[0];
  assert.equal(reference.kind, 'image');
  assert.equal(reference.name, '图.png');
  assert.equal(reference.previewable, true);
  assert.equal(reference.imageAspect, 2 / 3);
  assert.deepEqual(JSON.parse(JSON.stringify(reference)),
    { kind: 'image', name: '图.png', bytes: 8, mediaType: 'image/png', previewable: true, imageAspect: 2 / 3 });
  assert.doesNotMatch(JSON.stringify(persistent), /sha256|attachmentId|originalDimensions|private-marker/);
  assert.equal(persistent.assistantImages, undefined);
  assert.equal(mixed.userAttachments[1].previewable, undefined);
  assert.equal(mixed.userAttachments[1].imageAspect, undefined);
  assert.equal(imageRefs.get(mixed.userAttachments[1]), undefined);
  for (const [w, h] of [[16384, 1], [1, 16384], [9000, 3]]) {
    const extreme = user([{ type: 'image', attachment: { attachmentId: imageId, name: '极宽.png',
      mediaType: 'image/png', bytes: 8, width: w, height: h } }]).userAttachments[0];
    assert.equal(extreme.previewable, true);
    assert.equal(extreme.imageAspect, w / h);
    assert.ok(Number.isFinite(extreme.imageAspect) && extreme.imageAspect > 0);
    const storedExtreme = imageRefs.get(extreme);
    assert.ok(storedExtreme);
    assert.equal(storedExtreme.width, w);
    assert.doesNotMatch(JSON.stringify(extreme), /sha256|attachmentId|originalDimensions|private-marker/);
  }
  for (const bad of [
    { width: 0, height: 3 }, { width: 2, height: 0 }, { width: -2, height: 3 }, { width: 2.5, height: 3 },
    { width: 2 }, { width: 1e20, height: 3 }, { width: Number.NaN, height: 3, bytes: 8 },
    { width: 2, height: 3, bytes: 0 }, { width: 2, height: 3, bytes: 16 * 1024 * 1024 + 1 },
    { width: 2, height: 3, mediaType: 'image/svg+xml' }, { width: 2, height: 3, mediaType: 'text/html' },
    { width: 2, height: 3, attachmentId: marker }, { width: 2, height: 3, attachmentId: 'sha256:' + 'a'.repeat(63) },
    { width: 2, height: 3, originalDimensions: { width: 0, height: 1 } },
    { width: 2, height: 3, originalDimensions: { width: 2.5, height: 1 } }
  ]) {
    const rejected = user([{ type: 'image', attachment: { attachmentId: imageId, name: '坏.png',
      mediaType: 'image/png', bytes: 8, ...bad } }]).userAttachments[0];
    assert.equal(rejected.previewable, undefined, JSON.stringify(bad));
    assert.equal(rejected.imageAspect, undefined, JSON.stringify(bad));
    assert.equal(imageRefs.get(rejected), undefined);
    assert.doesNotMatch(JSON.stringify(rejected), /sha256|attachmentId|originalDimensions|private-marker/);
  }
  const storedRef = imageRefs.get(reference);
  assert.ok(storedRef);
  assert.deepEqual(JSON.parse(JSON.stringify(storedRef)),
    { attachmentId: imageId, mediaType: 'image/png', bytes: 8, width: 2, height: 3,
      name: '图.png', originalDimensions: { width: 4, height: 6 } });
  const reader = new SessionImageReader();
  reader.selectedSessionId = 'session-a';
  reader.hostRevision = 1;
  reader.mobileHostId = '';
  reader.activity = {};
  reader.trajectoryList = [persistent];
  const reply = data => ({ ok: true, value: { data, attachment: {
    attachmentId: imageId, mediaType: 'image/png', bytes: 8, width: 2, height: 3 } } });
  reader.conn = { async readSessionImage() { return reply(pngData); } };
  assert.equal(await reader.loadSessionImage(reference), 'data:image/png;base64,' + pngData);
  reader.trajectoryList = [];
  assert.equal(await reader.loadSessionImage(reference), '', '陈旧会话/非当前轨迹不得读取');
  reader.trajectoryList = [persistent];
  reader.conn = { async readSessionImage() { reader.selectedSessionId = 'session-b'; return reply(pngData); } };
  assert.equal(await reader.loadSessionImage(reference), '', '读取途中切换会话不得回放');
  reader.selectedSessionId = 'session-a';
  reader.conn = { async readSessionImage() { return reply('iVBORw0KGg=='); } };
  assert.equal(await reader.loadSessionImage(reference), '', '字节长度不匹配不得回放');
  const plain = user([text('原文 [file]')]);
  assert.equal(plain.body, '原文 [file]');
  assert.equal(plain.userAttachments, undefined);
  assert.equal(user('旧版正文').body, '旧版正文');
  const cleaned = user([{ type: 'file', attachment: {
    name: '\u202E名\n称.pdf', bytes: 0, mediaType: 'application/pdf'
  }}]).userAttachments[0];
  assert.equal(cleaned.name, '名称.pdf');
  assert.equal(cleaned.bytes, 0);
  assert.equal(cleaned.mediaType, 'application/pdf');
  const long = user([{ type: 'file', attachment: { name: '长'.repeat(118) + '🌈.pdf' } }]).userAttachments[0].name;
  assert.ok(long.length <= 120 && long.isWellFormed());
  for (const name of ['data:image/png;base64,private-marker', 'file:///private-marker', 'sha256:private-marker',
    'folder%2Fprivate-marker', 'A'.repeat(72) + '==', '..']) {
    const bad = user([{ type: 'file', attachment: { name, mediaType: 'private-marker/path', bytes: -4 } }]);
    const attachment = bad.userAttachments[0];
    assert.equal(attachment.name, '');
    assert.equal(attachment.mediaType, '');
    assert.equal(attachment.bytes, -1);
  }
  assert.equal(mergeTrajectoryItem(mixed, user([])).userText, mixed.userText);
  assert.equal(mergeTrajectoryItem(mixed, plain).userAttachments, undefined);
  assert.equal(mergeTrajectoryItem(plain, mixed).userAttachments.length, 2);
  assert.equal(mergeTrajectoryItem(plain, mixed).assistantImages, undefined);
  const assistant = projectWireRecord({ type: 'event', event: { type: 'assistant/message',
    data: { message: { content: [text('回答'), { type: 'reasoning', text: '思考' }] } } } });
  assert.equal(assistant.body, '回答');
  assert.equal(assistant.reasoning, '思考');
  assert.equal(assistant.userAttachments, undefined);
  assert.equal(assistant.assistantImages, undefined);
  const projectAssistant = content => projectWireRecord({ type: 'event', event: { type: 'assistant/message', seq: 8,
    data: { message: { content } } } });
  const assistantBlock = { type: 'image', attachment: { attachmentId: imageId,
    name: 'C:\\private-marker\\助手图.png', mediaType: 'image/png', bytes: 8, width: 2, height: 3,
    originalDimensions: { width: 4, height: 6 }, previewUri: marker }, data: marker };
  const assistantWithImage = projectAssistant([text('看图'), assistantBlock]);
  assert.equal(assistantWithImage.body, '看图');
  assert.equal(assistantWithImage.userAttachments, undefined);
  assert.ok(assistantWithImage.assistantImages);
  assert.equal(assistantWithImage.assistantImages.length, 1);
  const assistantImage = assistantWithImage.assistantImages[0];
  assert.equal(assistantImage.kind, 'image');
  assert.equal(assistantImage.name, '助手图.png');
  assert.equal(assistantImage.previewable, true);
  assert.equal(assistantImage.imageAspect, 2 / 3);
  assert.ok(imageRefs.get(assistantImage));
  assert.doesNotMatch(JSON.stringify(assistantWithImage), /private-marker|attachmentId|previewUri|sha256/);
  const pureAssistant = projectAssistant([assistantBlock]);
  assert.equal(pureAssistant.body, '');
  assert.equal(pureAssistant.reasoning, '');
  assert.ok(pureAssistant.assistantImages);
  assert.equal(pureAssistant.assistantImages.length, 1);
  assert.equal(pureAssistant.assistantImages[0].previewable, true);
  const emptyAssistant = makeItem(pureAssistant.id, pureAssistant.kind, pureAssistant.at);
  assert.equal(mergeTrajectoryItem(pureAssistant, emptyAssistant).body, '');
  assert.equal(mergeTrajectoryItem(pureAssistant, emptyAssistant).assistantImages, pureAssistant.assistantImages);
  assert.equal(mergeTrajectoryItem(emptyAssistant, pureAssistant).body, '');
  assert.equal(mergeTrajectoryItem(emptyAssistant, pureAssistant).assistantImages, pureAssistant.assistantImages);
  const replacedAssistant = mergeTrajectoryItem(projectAssistant([text('旧文')]), pureAssistant);
  assert.equal(replacedAssistant.body, '');
  assert.equal(replacedAssistant.assistantImages, pureAssistant.assistantImages);
  const invalidAssistant = projectAssistant([text('坏图'), { type: 'image', attachment: {
    attachmentId: marker, name: '坏.png', mediaType: 'image/png', bytes: 8, width: 2, height: 3 } }]);
  assert.equal(invalidAssistant.assistantImages, undefined);
  assert.equal(invalidAssistant.body, '坏图\n[image]');
  const externalAssistant = projectAssistant([{ type: 'image', uri: 'https://example.invalid/a.png',
    data: marker }, text('外链')]);
  assert.equal(externalAssistant.assistantImages, undefined);
  assert.equal(externalAssistant.body, '[image]\n外链');
  assert.doesNotMatch(JSON.stringify(externalAssistant), /private-marker|example\.invalid/);
  const fileAssistant = projectAssistant([{ type: 'file', attachment: { attachmentId: imageId,
    name: '报告.pdf', mediaType: 'application/pdf', bytes: 1234 } }, text('文件')]);
  assert.equal(fileAssistant.assistantImages, undefined);
  assert.equal(fileAssistant.body, '[file]\n文件');
  const markdownImage = projectAssistant([text('![图](https://example.invalid/a.png)')]);
  assert.equal(markdownImage.assistantImages, undefined);
  assert.equal(markdownImage.body, '![图](https://example.invalid/a.png)');
  const literalPlaceholder = projectAssistant([text('[image]')]);
  assert.equal(literalPlaceholder.assistantImages, undefined);
  assert.equal(literalPlaceholder.body, '[image]');
  const mixedPlaceholder = projectAssistant([text('[image]'), assistantBlock]);
  assert.equal(mixedPlaceholder.body, '[image]');
  assert.equal(mixedPlaceholder.assistantImages.length, 1);
  const literalPlusInvalid = projectAssistant([text('[image]'), { type: 'image' }]);
  assert.equal(literalPlusInvalid.assistantImages, undefined);
  assert.equal(literalPlusInvalid.body, '[image]\n[image]');
  const streamEvent = projectWireRecord({ type: 'event', event: { type: 'assistant/attempt', seq: 8,
    data: { message: { content: [assistantBlock] } } } });
  assert.equal(streamEvent.assistantImages, undefined);
  assert.equal(streamEvent.body, '[image]');
  reader.selectedSessionId = 'session-a';
  reader.conn = { async readSessionImage() { return reply(pngData); } };
  reader.trajectoryList = [assistantWithImage];
  assert.equal(await reader.loadSessionImage(assistantImage), 'data:image/png;base64,' + pngData);
  assert.equal(await reader.loadSessionImage({ ...assistantImage }), '', '助手图片必须按对象身份授权');
  reader.trajectoryList = [persistent];
  assert.equal(await reader.loadSessionImage(assistantImage), '', '非当前轨迹中的助手图片不得读取');
  // 缩略图短时内存缓存与并发合并：仅 thumbnail=true 生效，按受信 ref 五字段严格键控。
  const dataUri = 'data:image/png;base64,' + pngData;
  const makeImage = (attachmentId, bytes = 8, width = 2, height = 3, name = '图.png', mediaType = 'image/png') =>
    user([{ type: 'image', attachment: { attachmentId, name, mediaType, bytes, width, height } }]);
  const okReply = (ref, data = pngData) => ({ ok: true, value: { data, attachment: {
    attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height } } });
  const freshReader = (items) => {
    const created = new SessionImageReader();
    created.selectedSessionId = 'session-a';
    created.hostRevision = 1;
    created.mobileHostId = 'host-a';
    created.activity = {};
    created.conn = { async readSessionImage(sessionId, ref) { return okReply(ref); } };
    created.trajectoryList = items;
    return created;
  };
  // 通过真实 inbox 投影和 Hub 的投影回调取图，模拟 ArkUI @Prop 的深复制。
  const queueFixture = () => {
    const api = freshReader([]);
    api.unaryReady = api.controlReady = true;
    api.activity = new SessionActivity(api.projectQueueAttachment);
    let seq = 0;
    const update = (id = imageId, lane = 'next-turn') => {
      const picture = {type:'image', attachment:{attachmentId:id, name:'/private-marker/图.png',
        bytes:8, mediaType:'image/png', width:2, height:3, data:marker}};
      const doc = {type:'file', attachment:{attachmentId:imageId, name:'报告.pdf', bytes:12, mediaType:'application/pdf'}};
      const body = '原文（另有 1 个非文本块）';
      const row = {id:'same', source:{kind:'user'}, content:[doc, text(body), {type:'image', data:marker}, picture]};
      const inbox = {'next-turn':[], 'next-step':[]};
      inbox[lane].push(row, {...row, id:'hidden', source:{kind:'system'}});
      api.activity.update({seq:++seq, changes:[{key:'inbox',val:inbox}]});
      assert.equal(api.activity.queued.length,1);
      const live = api.activity.queued[0];
      assert.equal(live.attachmentBody,body);
      assert.equal(live.editableText,undefined);
      assert.equal(documentRefs.has(live.attachments[0]),false,'队列文件不能授权本地文档');
      assert.ok(imageRefs.has(live.attachments[1]));
      const serialized = JSON.stringify(live);
      assert.doesNotMatch(serialized,/private-marker|attachmentId|sha256:|base64/);
      const clone = JSON.parse(serialized);
      assert.deepEqual(clone.attachments.map(a=>[a.kind,a.name,a.bytes]),[['file','报告.pdf',12],['image','图.png',8]]);
      return clone;
    };
    return {api,update};
  };
  {
    const {api,update} = queueFixture();
    const observed = update();
    let calls = 0;
    api.conn = {async readSessionImage(session,ref){ calls++; assert.equal(session,'session-a'); return okReply(ref); }};
    const input = api.activity.queued[0].attachments[1];
    assert.equal(await api.loadSessionImage(input),'','队列原件也不是历史图');
    assert.equal(await api.loadSessionImage(input,true),'');
    assert.equal(api.peekSessionThumbnail(input),'');
    for (const index of [-1,0,0.5,2]) assert.equal(await api.loadQueuedThumbnail(observed,index),'');
    for (const change of [{id:'foreign'},{queueOwner:-1},{attachmentRevision:undefined},
      {text:'changed'},{placement:'steering'},{attachments:[]},
      {attachments:[null,{...observed.attachments[1],name:'changed.png'}]}]) {
      assert.equal(await api.loadQueuedThumbnail({...observed,...change},1),'');
    }
    assert.equal(calls,0);
    assert.equal(await api.loadQueuedThumbnail(observed,1),dataUri);
    assert.equal(await api.loadQueuedThumbnail(observed,1),dataUri);
    assert.equal(calls,1);
    const replacement = update('sha256:'+'c'.repeat(64));
    assert.equal(await api.loadQueuedThumbnail(observed,1),'','同名同尺寸的替换不复用旧投影');
    assert.equal(await api.loadQueuedThumbnail(replacement,1),dataUri);
    assert.equal(calls,2);
    const steered = update(imageId,'next-step');
    assert.equal(await api.loadQueuedThumbnail(steered,1),dataUri);
    api.activity.queued = [];
    assert.equal(await api.loadQueuedThumbnail(steered,1),'','离队后拒绝缓存命中');
  }
  for (const key of ['removed','replaced','owner','host','session','connection','offline']) {
    const {api,update} = queueFixture();
    const observed = update();
    const pending = Promise.withResolvers();
    let calls = 0;
    api.conn = {readSessionImage(session,ref){ calls++; return pending.promise.then(()=>okReply(ref)); }};
    const first = api.loadQueuedThumbnail(observed,1);
    const joined = api.loadQueuedThumbnail(observed,1);
    assert.equal(calls,1);
    if (key==='removed') api.activity.queued = [];
    if (key==='replaced') update();
    if (key==='owner') api.activity = new SessionActivity(api.projectQueueAttachment);
    if (key==='host') api.hostRevision++;
    if (key==='session') api.selectedSessionId = 'other';
    if (key==='connection') api.conn = {};
    if (key==='offline') api.controlReady = false;
    pending.resolve();
    assert.deepEqual(await Promise.all([first,joined]),['',''],key);
  }
  const proj1 = makeImage(imageId);
  const proj2 = makeImage(imageId, 8, 2, 3, '同图另一投影.png');
  const img1 = proj1.userAttachments[0];
  const img2 = proj2.userAttachments[0];
  assert.notEqual(img1, img2);
  const keyFields = ref => ({ attachmentId: ref.attachmentId, mediaType: ref.mediaType,
    bytes: ref.bytes, width: ref.width, height: ref.height });
  assert.deepEqual(JSON.parse(JSON.stringify(keyFields(imageRefs.get(img1)))),
    JSON.parse(JSON.stringify(keyFields(imageRefs.get(img2)))), '同一图片不同投影对象的受信ref五字段应一致');
  const cacheReader = freshReader([proj1, proj2]);
  let cacheCalls = 0;
  cacheReader.conn = { async readSessionImage(sessionId, ref) { cacheCalls++; return okReply(ref); } };
  assert.equal(await cacheReader.loadSessionImage(img1, true), dataUri);
  assert.equal(cacheCalls, 1);
  assert.equal(await cacheReader.loadSessionImage(img2, true), dataUri, '同一图不同投影对象应共享缩略图缓存');
  assert.equal(cacheCalls, 1);
  assert.equal(await cacheReader.loadSessionImage(img1), dataUri, '默认完整预览仍走原始读取');
  assert.equal(cacheCalls, 2, '默认完整预览不得命中缩略图缓存');
  assert.equal(await cacheReader.loadSessionImage(img1, 1), dataUri, '仅thumbnail=true可使用缓存');
  assert.equal(cacheCalls, 3);
  const outsider = makeImage(imageId, 8, 2, 3, '未归属.png').userAttachments[0];
  assert.equal(await cacheReader.loadSessionImage(outsider, true), '', '非当前轨迹对象不得命中缓存');
  assert.equal(cacheCalls, 3);
  const peekReader = freshReader([proj1, proj2]);
  let peekCalls = 0;
  peekReader.conn = { async readSessionImage(sessionId, ref) { peekCalls++; return okReply(ref); } };
  const peekActivity = peekReader.activity;
  const peekConn = peekReader.conn;
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '未加载前peek不得命中');
  assert.equal(peekCalls, 0, 'peek未命中不得发起请求');
  assert.equal(await peekReader.loadSessionImage(img1, true), dataUri);
  assert.equal(peekCalls, 1);
  assert.equal(peekReader.peekSessionThumbnail(img1), dataUri, '当前作用域与原对象peek应命中');
  assert.equal(peekReader.peekSessionThumbnail(img2), dataUri, '轨迹内同ref投影对象应可peek命中');
  assert.equal(peekCalls, 1, 'peek命中不得发起请求');
  assert.equal(peekReader.peekSessionThumbnail(outsider), '', '非当前轨迹对象peek不得命中');
  assert.equal(peekReader.peekSessionThumbnail({ ...img1 }), '', '复制对象非原附件peek不得命中');
  assert.equal(peekCalls, 1, 'peek未命中不得发起请求');
  peekReader.selectedSessionId = 'session-b';
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '跨会话peek不得命中');
  peekReader.selectedSessionId = 'session-a';
  peekReader.hostRevision = 2;
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '主机世代变化peek不得命中');
  peekReader.hostRevision = 1;
  peekReader.mobileHostId = 'host-b';
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '主机变化peek不得命中');
  peekReader.mobileHostId = 'host-a';
  peekReader.activity = {};
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '活动对象变化peek不得命中');
  peekReader.activity = peekActivity;
  peekReader.conn = { async readSessionImage(sessionId, ref) { peekCalls++; return okReply(ref); } };
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '连接变化peek不得命中');
  peekReader.conn = peekConn;
  assert.equal(peekReader.peekSessionThumbnail(img1), dataUri, '恢复原范围后缓存仍可命中');
  peekReader.trajectoryList = [];
  assert.equal(peekReader.peekSessionThumbnail(img1), '', '轨迹移除后peek不得命中');
  peekReader.trajectoryList = [proj1, proj2];
  assert.equal(peekReader.peekSessionThumbnail(img1), dataUri);
  assert.equal(peekCalls, 1, 'peek全流程不得发起请求');
  const dimItem = makeImage(imageId, 8, 3, 3, '宽度不同.png');
  const mediaItem = makeImage(imageId, 8, 2, 3, '类型不同.png', 'image/jpeg');
  const keyReader = freshReader([proj1, dimItem, mediaItem]);
  let keyCalls = 0;
  keyReader.conn = { async readSessionImage(sessionId, ref) { keyCalls++; return okReply(ref); } };
  assert.equal(await keyReader.loadSessionImage(img1, true), dataUri);
  assert.equal(await keyReader.loadSessionImage(dimItem.userAttachments[0], true), dataUri);
  assert.equal(await keyReader.loadSessionImage(mediaItem.userAttachments[0], true),
    'data:image/jpeg;base64,' + pngData);
  assert.equal(keyCalls, 3, '受信ref尺寸或类型不同不得共用缓存键');
  const scopeReader = freshReader([proj1, proj2]);
  const seenSessions = [];
  let scopeCalls = 0;
  scopeReader.conn = { async readSessionImage(sessionId, ref) {
    scopeCalls++; seenSessions.push(sessionId); return okReply(ref);
  } };
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 1);
  scopeReader.selectedSessionId = 'session-b';
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 2, '跨会话不得复用缓存');
  assert.equal(seenSessions[1], 'session-b');
  scopeReader.selectedSessionId = 'session-a';
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 3, '跨会话返回原会话不得复用旧缓存');
  scopeReader.hostRevision = 2;
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 4, '主机世代变化必须失效');
  scopeReader.mobileHostId = 'host-b';
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 5, '主机变化必须失效');
  scopeReader.activity = {};
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 6, '活动对象变化必须失效');
  scopeReader.conn = { async readSessionImage(sessionId, ref) { scopeCalls++; return okReply(ref); } };
  assert.equal(await scopeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(scopeCalls, 7, '连接变化必须失效');
  const expReader = freshReader([proj1]);
  let expCalls = 0;
  expReader.conn = { async readSessionImage(sessionId, ref) { expCalls++; return okReply(ref); } };
  now = 2000000;
  assert.equal(await expReader.loadSessionImage(img1, true), dataUri);
  assert.equal(expCalls, 1);
  now += 29999;
  assert.equal(expReader.peekSessionThumbnail(img1), dataUri, 'TTL内peek应命中');
  assert.equal(await expReader.loadSessionImage(img1, true), dataUri);
  assert.equal(expCalls, 1, 'TTL内应命中且peek不续期');
  now += 1;
  assert.equal(expReader.peekSessionThumbnail(img1), '', 'TTL过期peek不得命中');
  assert.equal(expCalls, 1, '过期peek不得发起请求');
  assert.equal(expReader.sessionImageCache.size, 0, '过期条目应由peek清理');
  assert.equal(await expReader.loadSessionImage(img1, true), dataUri);
  assert.equal(expCalls, 2, 'TTL约30秒过期后必须重新读取');
  const failReader = freshReader([proj1]);
  let failAttempt = 0;
  failReader.conn = { async readSessionImage(sessionId, ref) {
    failAttempt++;
    if (failAttempt === 1) throw new Error('boom');
    if (failAttempt === 2) return okReply(ref, 'iVBORw0KGg==');
    if (failAttempt === 3) return { ok: false };
    return okReply(ref);
  } };
  assert.equal(await failReader.loadSessionImage(img1, true), '');
  assert.equal(await failReader.loadSessionImage(img1, true), '');
  assert.equal(await failReader.loadSessionImage(img1, true), '');
  assert.equal(failAttempt, 3);
  assert.equal(failReader.sessionImageCache.size, 0, '失败不得缓存');
  assert.equal(await failReader.loadSessionImage(img1, true), dataUri);
  assert.equal(failAttempt, 4);
  assert.equal(await failReader.loadSessionImage(img1, true), dataUri);
  assert.equal(failAttempt, 4, '成功后才可命中缓存');
  const mergeReader = freshReader([proj1, proj2]);
  let mergeCalls = 0;
  let releaseMerge = () => {};
  mergeReader.conn = { readSessionImage(sessionId, ref) {
    mergeCalls++;
    return new Promise(resolve => { releaseMerge = () => resolve(okReply(ref)); });
  } };
  const mergePending1 = mergeReader.loadSessionImage(img1, true);
  const mergePending2 = mergeReader.loadSessionImage(img2, true);
  assert.equal(mergeCalls, 1, '同ref并发请求必须合并');
  releaseMerge();
  assert.equal(await mergePending1, dataUri);
  assert.equal(await mergePending2, dataUri);
  assert.equal(mergeCalls, 1);
  assert.equal(mergeReader.sessionImagePending.size, 0);
  const mergeReader2 = freshReader([proj1, proj2]);
  let mergeCalls2 = 0;
  let releaseMerge2 = () => {};
  mergeReader2.conn = { readSessionImage(sessionId, ref) {
    mergeCalls2++;
    return new Promise(resolve => { releaseMerge2 = () => resolve(okReply(ref)); });
  } };
  const mergeOwned = mergeReader2.loadSessionImage(img1, true);
  const mergeUnlisted = mergeReader2.loadSessionImage(img2, true);
  assert.equal(mergeCalls2, 1);
  mergeReader2.trajectoryList = [proj1];
  releaseMerge2();
  assert.equal(await mergeOwned, dataUri);
  assert.equal(await mergeUnlisted, '', '合并请求返回时仍须校验各自对象归属当前轨迹');
  const lateReader = freshReader([proj1]);
  let lateCalls = 0;
  let releaseLate = () => {};
  lateReader.conn = { readSessionImage(sessionId, ref) {
    lateCalls++;
    return new Promise(resolve => { releaseLate = () => resolve(okReply(ref)); });
  } };
  const latePending = lateReader.loadSessionImage(img1, true);
  assert.equal(lateCalls, 1);
  lateReader.selectedSessionId = 'session-b';
  releaseLate();
  assert.equal(await latePending, '', '读取途中切换会话的迟到结果不得回放');
  lateReader.selectedSessionId = 'session-a';
  const retryPending = lateReader.loadSessionImage(img1, true);
  assert.equal(lateCalls, 2, '迟到结果不得缓存');
  releaseLate();
  assert.equal(await retryPending, dataUri);
  const cycleReader = freshReader([proj1]);
  const resolvers = [];
  cycleReader.conn = { readSessionImage(sessionId, ref) {
    return new Promise(resolve => { resolvers.push(data => resolve(okReply(ref, data))); });
  } };
  const oldPending = cycleReader.loadSessionImage(img1, true);
  assert.equal(resolvers.length, 1);
  cycleReader.selectedSessionId = 'session-b';
  cycleReader.invalidateSessionImageCache();
  cycleReader.selectedSessionId = 'session-a';
  const newPending = cycleReader.loadSessionImage(img1, true);
  assert.equal(resolvers.length, 2, '会话往返后旧在途请求不得复用');
  resolvers[1](pngData);
  assert.equal(await newPending, dataUri);
  resolvers[0]('AAAAAAAAAAA=');
  assert.equal(await oldPending, '', '旧作用域迟到结果不得返回');
  assert.equal(await cycleReader.loadSessionImage(img1, true), dataUri, '旧迟到结果不得覆盖新作用域缓存');
  assert.equal(resolvers.length, 2);
  const holdReader = freshReader([proj1]);
  let holdCalls = 0;
  holdReader.conn = { async readSessionImage(sessionId, ref) { holdCalls++; return okReply(ref); } };
  assert.equal(await holdReader.loadSessionImage(img1, true), dataUri);
  assert.equal(holdReader.sessionImageCache.size, 1);
  assert.equal(holdReader.sessionImagePending.size, 0);
  assert.equal(Object.keys(holdReader.sessionImageScope).sort().join(','), 'activity,conn,hostId,hostRevision,sessionId');
  assert.equal(holdReader.sessionImageScope.activity, holdReader.activity);
  assert.equal(holdReader.sessionImageScope.conn, holdReader.conn);
  const heldValues = [...holdReader.sessionImageCache.values()];
  assert.equal(heldValues.length, 1);
  assert.equal(Object.keys(heldValues[0]).sort().join(','), 'expiresAt,uri');
  assert.equal(JSON.stringify(holdReader.sessionImageScope).includes('trajectory'), false);
  holdReader.trajectoryList = [];
  assert.equal(await holdReader.loadSessionImage(img1, true), '', '轨迹清空后未归属对象不得命中缓存');
  assert.equal(holdCalls, 1);
  holdReader.trajectoryList = [proj1];
  holdReader.invalidateSessionImageCache();
  assert.equal(holdReader.sessionImageCache.size, 0, '清空缓存必须释放条目');
  assert.equal(holdReader.sessionImageCacheChars, 0);
  assert.equal(holdReader.sessionImagePending.size, 0);
  assert.equal(await holdReader.loadSessionImage(img1, true), dataUri);
  assert.equal(holdCalls, 2, '清空后必须重新读取');
  const lruIds = Array.from({ length: 17 }, (_, i) => 'sha256:' + (i + 1).toString(16).padStart(64, '0'));
  const lruItem = user(lruIds.map(id => ({ type: 'image', attachment: {
    attachmentId: id, name: id.slice(-4) + '.png', mediaType: 'image/png', bytes: 8, width: 2, height: 3 } })));
  const lruFiles = lruItem.userAttachments;
  assert.equal(lruFiles.length, 17);
  const lruReader = freshReader([lruItem]);
  let lruCalls = 0;
  lruReader.conn = { async readSessionImage(sessionId, ref) { lruCalls++; return okReply(ref); } };
  for (let i = 0; i < 16; i++) {
    assert.equal(await lruReader.loadSessionImage(lruFiles[i], true), dataUri);
  }
  assert.equal(lruCalls, 16);
  assert.equal(lruReader.sessionImageCache.size, 16);
  assert.equal(await lruReader.loadSessionImage(lruFiles[0], true), dataUri);
  assert.equal(lruCalls, 16, '重复读取应命中');
  assert.equal(await lruReader.loadSessionImage(lruFiles[16], true), dataUri);
  assert.equal(lruCalls, 17, '超过16项应淘汰最久未使用');
  assert.equal(await lruReader.loadSessionImage(lruFiles[0], true), dataUri);
  assert.equal(lruCalls, 17, '刚使用的第1项不应被淘汰');
  assert.equal(await lruReader.loadSessionImage(lruFiles[1], true), dataUri);
  assert.equal(lruCalls, 18, '最久未使用的第2项应被淘汰');
  const peekLruReader = freshReader([lruItem]);
  let peekLruCalls = 0;
  peekLruReader.conn = { async readSessionImage(sessionId, ref) { peekLruCalls++; return okReply(ref); } };
  for (let i = 0; i < 16; i++) {
    assert.equal(await peekLruReader.loadSessionImage(lruFiles[i], true), dataUri);
  }
  assert.equal(peekLruReader.peekSessionThumbnail(lruFiles[0]), dataUri, 'peek命中应返回缓存');
  assert.equal(peekLruCalls, 16, 'peek不得发起请求');
  assert.equal(await peekLruReader.loadSessionImage(lruFiles[16], true), dataUri);
  assert.equal(peekLruCalls, 17);
  assert.equal(peekLruReader.peekSessionThumbnail(lruFiles[0]), dataUri, 'peek命中应touch LRU不得淘汰第1项');
  assert.equal(peekLruReader.peekSessionThumbnail(lruFiles[1]), '', '最久未使用第2项应被淘汰');
  assert.equal(peekLruCalls, 17, 'peek未命中不得发起请求');
  const bigLen = 900000;
  const bigData = 'A'.repeat(bigLen);
  const bigBytes = Math.floor(bigLen / 4) * 3;
  const bigIds = [1, 2, 3, 4].map(n => 'sha256:' + (100 + n).toString(16).padStart(64, '0'));
  const bigItem = user(bigIds.map(id => ({ type: 'image', attachment: {
    attachmentId: id, name: '大图.png', mediaType: 'image/png', bytes: bigBytes, width: 2, height: 3 } })));
  const bigFiles = bigItem.userAttachments;
  const bigReader = freshReader([bigItem]);
  let bigCalls = 0;
  bigReader.conn = { async readSessionImage(sessionId, ref) { bigCalls++; return okReply(ref, bigData); } };
  const bigUri = 'data:image/png;base64,' + bigData;
  for (let i = 0; i < 3; i++) {
    assert.equal(await bigReader.loadSessionImage(bigFiles[i], true), bigUri);
  }
  assert.equal(bigCalls, 3);
  assert.equal(bigReader.sessionImageCache.size, 2, '合计超过2Mi字符应淘汰最旧项');
  assert.ok(bigReader.sessionImageCacheChars <= 2 * 1024 * 1024);
  assert.equal(await bigReader.loadSessionImage(bigFiles[2], true), bigUri);
  assert.equal(bigCalls, 3, '保留的最新大图应命中');
  assert.equal(await bigReader.loadSessionImage(bigFiles[0], true), bigUri);
  assert.equal(bigCalls, 4, '被淘汰的最旧大图应重新读取');
  assert.ok(bigReader.sessionImageCacheChars <= 2 * 1024 * 1024);
  const hugeLen = 2 * 1024 * 1024;
  const hugeBytes = Math.floor(hugeLen / 4) * 3;
  const hugeId = 'sha256:' + (999).toString(16).padStart(64, '0');
  const hugeItem = makeImage(hugeId, hugeBytes, 2, 3, '超大.png');
  const hugeFile = hugeItem.userAttachments[0];
  const hugeReader = freshReader([proj1, hugeItem]);
  let hugeCalls = 0;
  hugeReader.conn = { async readSessionImage(sessionId, ref) {
    hugeCalls++;
    return okReply(ref, ref.bytes === hugeBytes ? 'A'.repeat(hugeLen) : pngData);
  } };
  assert.equal(await hugeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(hugeReader.sessionImageCache.size, 1);
  const hugeUri = await hugeReader.loadSessionImage(hugeFile, true);
  assert.equal(hugeUri.length, 'data:image/png;base64,'.length + hugeLen);
  assert.equal(hugeCalls, 2);
  assert.equal(hugeReader.sessionImageCache.size, 1, '单图超过2Mi字符不得缓存也不得挤掉已有条目');
  assert.equal(await hugeReader.loadSessionImage(hugeFile, true), hugeUri);
  assert.equal(hugeCalls, 3, '超限单图每次都应原始读取');
  assert.equal(await hugeReader.loadSessionImage(img1, true), dataUri);
  assert.equal(hugeCalls, 3, '已有小图缓存保持命中');
  const projectAgent = (source, content) => projectWireRecord({type:'event',event:{type:'user/message',seq:43,data:{source,content}}});
  const notice = projectAgent({kind:'tool-jobs', form:'notice', summary:'test done'},[text('full output')]);
  assert.equal(notice.relayKind, 'tool-jobs');
  assert.equal(notice.progress, 'test done');
  assert.equal(notice.body,'full output');
  assert.equal(projectAgent({kind:'user'},[text('background job example')]).relayKind,undefined);
  const relay = {kind:'agent-message',form:'relay',senderSessionId:'lead'};
  const envelope = [text('Agent lead sent a message: '),text('Test task'),text('Your final answer is delivered automatically if your parent is still online. Test text, the completion notice omits your final answer; include the result and relevant evidence in that message.')];
  assert.equal(projectAgent(relay,envelope).body,'Test task');
  assert.equal(projectAgent(relay,envelope).relaySender,'lead');
  assert.equal(projectAgent({...relay,senderSessionId:''},envelope).relayKind,undefined);
  assert.match(user(envelope).body,/Agent lead/);
  const result = projectAgent({kind:'subagent-settled',form:'notice',senderSessionId:'child',summary:'result',stopReason:'completed'},
    [text('result'),text('Its closing message:'),text('Value')]);
  assert.equal(result.body,'Value');
  assert.equal(result.relayReason,'completed');
  assert.equal(mergeTrajectoryItem(result,user([])).relayKind,'subagent-settled');
  assert.equal(mergeTrajectoryItem(result,plain).relayKind,undefined);
  const skillBody = '<skill_content name="ohos-document-view">\n<skill_resources>/data/storage/el2/private</skill_resources>\n<skill_instructions>私有技能指令</skill_instructions>\n</skill_content>';
  const injection = projectAgent({kind:'skill-invocation',name:'ohos-document-view',form:'instructions'},[text(skillBody)]);
  assert.equal(injection.internal,true,'结构化 skill-invocation 注入不得进入对话气泡');
  assert.equal(projectAgent({kind:'skill-invocation'},[text(skillBody)]).internal,true);
  const promptText = '/ohos-document-view QAREF182 检查文档';
  const prompt = projectAgent({kind:'user'},[text(promptText)]);
  assert.equal(prompt.internal,false);
  assert.equal(prompt.body,promptText);
  const handwritten = projectAgent({kind:'user'},[text(skillBody)]);
  assert.equal(handwritten.internal,false,'用户手写同名 XML 必须保留');
  assert.equal(handwritten.body,skillBody);
  assert.equal(projectAgent(undefined,[text(skillBody)]).internal,false);
}

await verify(hub, model);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ["if (sender && ((attribution", "if (true && ((attribution"],
    ["if (item.relayKind && Array.isArray(text.value))", "if (false)"],
    ["splitBlocks(text.value, item.speaker === Speaker.USER, formalAssistant)", "splitBlocks(text.value, false, formalAssistant)"],
    ["if (!user && assistantMessage && blockType === 'image') {", "if (false) {"],
    ["if (projected.previewable === true) {", "if (projected.previewable !== false) {"],
    ["result.assistantImages = assistantImages;", ""],
    ["if (assistantImages[mi] === file) { return true; }", "if (false) { return true; }"],
    ["getRecord(block, 'attachment')", 'block'],
    ["attachmentLeaf(getString(ref, 'name') ?? '')", "getString(ref, 'name') ?? ''"],
    ['userText?.push(text);', ''], ['bytes >= 0 && Number.isSafeInteger(bytes)', 'true'],
    ['summary.previewable = true;', 'summary.previewable = false;'],
    ['summary.imageAspect = width / height;', ''],
    ['summary.imageAspect = width / height;', 'summary.imageAspect = width;'],
    ["} else if (origin === 'skill-invocation') {", "} else if (false) {"],
    ['SESSION_IMAGE_REFS.set(summary, stored);', ''],
    ['messageAttachment(kind, block, false);','messageAttachment(kind, block, true);'],
    ['current.attachmentRevision === item.attachmentRevision','true'],
    ['this.queuedImage(item, index) === file','true'],
    ["if (decoded !== bytes) { return ''; }", ''],
    ["if (uri.length === 0 || uri.length > SESSION_IMAGE_CACHE_MAX_CHARS) {", "if (false) {"],
    ['return cached.uri;', "return '';"],
    ['return entry.uri;', "return '';"],
    ["if (scope === undefined || !this.sessionImageScopeCurrent(scope)) { return ''; }",
      "if (scope === undefined) { return ''; }"],
    ['existing.activity === owner && existing.conn === conn', 'true'],
    ["ref.bytes + ':' + ref.width + ':' + ref.height", "ref.bytes + ':' + ref.height"],
    ['const pending: SessionImagePendingEntry | undefined = this.sessionImagePending.get(key);',
      'const pending: SessionImagePendingEntry | undefined = undefined;']
  ]) {
    const mutant = hub.replace(from, to);
    assert.notEqual(mutant, hub);
    await assert.rejects(() => verify(mutant, model), assert.AssertionError, from);
  }
  await assert.rejects(() => verify(hub, model.replace('merged.userText = source.userText;', '')), assert.AssertionError);
  await assert.rejects(() => verify(hub, model.replace(
    'merged.assistantImages = next.assistantImages !== undefined ? next.assistantImages : previous.assistantImages;', '')),
    assert.AssertionError);
  await assert.rejects(() => verify(hub, model.replace(
    'next.assistantImages !== undefined ? next : previous', 'false ? next : previous')), assert.AssertionError);
}
console.log('PASS 用户消息附件：原文、混合块顺序、可读回退、字段白名单、重放合并与匿名引用');
