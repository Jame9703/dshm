#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import assert from 'node:assert/strict';

const source = name => readFileSync(new URL('../connection/src/main/ets/protocol/' + name + '.ets', import.meta.url),'utf8');
const parser = source('WorkspacePart').split('export async function workspacePost')[0];
const data = Uint8Array.of(0,255,13,10,45,45,1,2);
const metadata = { type:'server-response', rpcId:'test', result:{ ok:true,
  value:{ absolutePath:'/work/图.png', version:'v1', data:null, bytes:data.length, offset:0, eof:true } },
  attachments:[{ path:['data'], codec:'bytes', part:'bytes-0' }] };
async function envelope(meta) {
  const fields = new FormData();
  fields.set('bytes-0', new Blob([data]));
  fields.set('metadata', JSON.stringify(meta));
  const response = new Response(fields);
  return [new Uint8Array(await response.arrayBuffer()),response.headers.get('content-type')];
}
async function verify(code) {
  const body = (source('JsonValue') + '\n' + code).replace(/^import [^;]+;/gm,'').replaceAll('export ','');
  const parse = runInNewContext(stripTypeScriptTypes(body)+'\nworkspacePart', {
    util:{ TextDecoder:{ create:(...args)=>({ decodeToString: bytes=>new TextDecoder(...args).decode(bytes) }) } }
  });
  const read = (bytes,type) => parse(bytes,type,'test','/work/图.png','v1',data.length);
  const [raw,type] = await envelope(metadata);
  assert.deepEqual([...read(raw,type)],[...data]);
  assert.equal(read(raw,'application/json'),undefined);
  assert.equal(read(raw.slice(0,-8),type),undefined);
  for (const change of [m=>m.rpcId='old',m=>m.result.ok=false,m=>m.result.value.bytes++,
    m=>m.result.value.version='other',m=>m.result.value.absolutePath='/different',
    m=>m.result.value.offset++,m=>m.result.value.eof=false,m=>m.attachments[0].path=['wrong'],m=>m.attachments[0].path=['value','data'],
    m=>m.attachments[0].part='bytes-1',m=>m.attachments.push(m.attachments[0])]) {
    const meta=structuredClone(metadata);
    change(meta);
    assert.equal(read(...await envelope(meta)),undefined);
  }
}
await verify(parser);
if (process.argv.includes('--self-test')) {
  for (const field of ["getString(value, 'version') !== version","getString(envelope, 'rpcId') !== id",
    "getNumber(value, 'offset') !== 0"]) {
    await assert.rejects(verify(parser.replace(field, 'false')), assert.AssertionError);
  }
}
console.log('PASS workspace multipart response identity, framing and exact bytes');
