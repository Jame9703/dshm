#!/usr/bin/env node
/** 在内存中执行真实消息投影，验证用户附件只保留允许呈现的字段。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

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
async function verify(source, trajectory) {
  const parts = [
    json,
    replies.replace(/^import .*$/gm, ''),
    ...['makeItem', 'mergeTrajectoryItem'].map(n => extract(trajectory, n)),
    ...['isUserAuthoredEvent', 'isSystemAuthoredEvent', 'isConversationVisibleEvent'].map(n => extract(events, n)),
    extract(schemas, 'slotBinding'),
    ...['projectWireRecord', 'resolveSlot', 'isReasoningBlock', 'isToolCallBlock', 'asText',
      'submittedPlanOf', 'messageAttachment', 'attachmentLeaf', 'splitBlocks', 'textFromBlocks'].map(n => extract(source, n)),
    'const SESSION_IMAGE_REFS = new WeakMap();',
    'class SessionImageReader {', extractMethod(source, 'loadSessionImage'), '}',
    '({ projectWireRecord, mergeTrajectoryItem, makeItem, SessionImageReader, SESSION_IMAGE_REFS })'
  ];
  const { projectWireRecord, mergeTrajectoryItem, makeItem, SessionImageReader, SESSION_IMAGE_REFS: imageRefs } = runInNewContext(
    stripTypeScriptTypes(parts.join('\n').replaceAll('export ', '')), {
      WeakMap, ToolState: { PENDING: 'pending' }, Speaker: { USER: 'user', ASSISTANT: 'assistant' },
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
    ["if (assistantImages[mi] === file) { owned = true; break; }", "if (false) { owned = true; break; }"],
    ["getRecord(block, 'attachment')", 'block'],
    ["attachmentLeaf(getString(ref, 'name') ?? '')", "getString(ref, 'name') ?? ''"],
    ['userText?.push(text);', ''], ['bytes >= 0 && Number.isSafeInteger(bytes)', 'true'],
    ['summary.previewable = true;', 'summary.previewable = false;'],
    ['summary.imageAspect = width / height;', ''],
    ['summary.imageAspect = width / height;', 'summary.imageAspect = width;'],
    ["} else if (origin === 'skill-invocation') {", "} else if (false) {"],
    ['SESSION_IMAGE_REFS.set(summary, stored);', ''],
    ["if (decoded !== bytes) { return ''; }", '']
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
