/** Run the ArkTS projection and queue parsers with the same inputs as the phone. */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const wire = read('appstate/src/main/ets/model/Wire.ets');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const names = read('dshcompat/src/main/ets/RemoteEvents.ets')
  .match(/^export const PROJECTION_(?:SESSION_STATS|INBOX|USER_QUESTIONS|AGENT_PRESET|TOKEN_USAGE|GOAL|PLAN|TODOS|MODEL_SELECTION|CONVERSATION_CONTINUATION):.*$/gm);
export const activitySource = read('appstate/src/main/ets/model/SessionActivity.ets');

export function compileActivity(source = activitySource) {
  const room = [
    ...names, json,
    wire.match(/^let nextQueueAttachmentRevision:.*$/m)[0],
    ...['projectQueuedItems', 'queuedTextOf', 'readString'].map(name =>
      wire.match(new RegExp('function ' + name + '\\([\\s\\S]*?^\\}', 'm'))[0]),
    source.replace(/^import .*;$/gm, ''), '({ SessionActivity, getRecord })'
  ].join('\n').replaceAll('export ', '');
  return runInNewContext(stripTypeScriptTypes(room), {});
}

export const { SessionActivity, getRecord } = compileActivity();
