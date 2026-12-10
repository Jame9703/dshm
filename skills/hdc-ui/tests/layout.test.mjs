import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect, scope, resolveNode, center, newControls } from '../scripts/layout.mjs'
import { select, quote, resolveEntry } from '../scripts/device.mjs'

function node(type,attrs = {},children = []) {
  return {attributes:{type,visible:'true',enabled:'true',bounds:'[0,0][300,200]',...attrs},children}
}
function window(children,attrs = {}) {
  return node('root',{bundleName:'app.example',hostWindowId:'4',focused:'true',...attrs},children)
}
function read(children) {
  return scope(inspect(node('',{},[window(children)]),'target'))
}

test('ArkWeb virtual ancestors pass through; transparent native panels stay hidden',()=>{
  const role = node('button',{text:'角色',opacity:'0.000000'})
  const hidden = node('Column',{opacity:'0.000000'},[node('Button',{text:'侧栏'})])
  const virtual = node('genericContainer',{visible:'false',bounds:'[0,0][0,0]'},[role])
  const area = read([hidden,node('Web',{},[node('rootWebArea',{opacity:'0.000000'},[virtual])])])
  assert.deepEqual(area.nodes.flatMap(n=>n.names),['角色'])
})

test('current dialog excludes controls behind the overlay',()=>{
  const sameLabel = node('button',{text:'确定'})
  const area = read([sameLabel,node('dialog',{text:'选项'},[sameLabel])])
  assert.equal(resolveNode(area.nodes,{name:'确定'}).dialog,area.windows[0].dialog.path)
})

test('ambiguous labels, disabled controls and stale references stop before input',()=>{
  const first = node('button',{text:'打开',bounds:'[20,10][40,30]'})
  const second = node('button',{text:'打开',bounds:'[40,10][60,30]'})
  const area = read([first,second,node('button',{text:'提交',enabled:'false'})])
  assert.throws(()=>resolveNode(area.nodes,{name:'打开'}),e=>e.candidates.length===2)
  assert.throws(()=>resolveNode(area.nodes,{name:'提交'}),/disabled/)
  const ref = area.nodes[1].ref
  assert.deepEqual(center(resolveNode(area.nodes,{ref}).bounds),[50,20])
  second.attributes.bounds='[42,10][62,30]'
  assert.throws(()=>resolveNode(read([first,second]).nodes,{ref}),/No current match/)
})

test('window focus, display ID and clip constrain coordinates',()=>{
  const cropped = node('Row',{bounds:'[25,40][75,90]',clip:'true'},[node('Text',{text:'当前'})])
  const tree = node('',{},[window([cropped]),window([node('Text',{text:'后台'})],{focused:'false'}),
    window([node('Text',{text:'副屏'})],{displayId:'1'})])
  const view = inspect(tree,'unit')
  assert.equal(view.windows.length,2)
  assert.deepEqual(scope(view).nodes.map(n=>n.names),[['当前']])
  assert.deepEqual(scope(view).nodes[0].bounds,[25,40,75,90])
})

test('device selection requires a unique connected target',()=>{
  assert.equal(select(['usb','wireless'],'wireless'),'wireless')
  assert.throws(()=>select(['usb','wireless']),/Select/)
  assert.throws(()=>select(['usb'],'old'),/Select/)
  assert.throws(()=>select([]),/No devices/)
})

test('single quotes and shell metacharacters remain inside one remote argument',()=>{
  assert.equal(quote("a'b & $(date)"),"'a'\\''b & $(date)'")
})

test('installed entry module can be selected without an entryModuleName',()=>{
  const entry = {moduleName:'tablet',moduleType:1,mainElementName:'Start'}
  const shared = {moduleName:'runtime',moduleType:3}
  assert.equal(resolveEntry({entryModuleName:'',hapModuleInfos:[shared,entry]}),'Start')
  const other = {...entry,moduleName:'phone',mainElementName:'Mobile'}
  assert.throws(()=>resolveEntry({hapModuleInfos:[entry,other]}),/unique/)
  assert.equal(resolveEntry({entryModuleName:'phone',hapModuleInfos:[entry,other]}),'Mobile')
})

test('fresh ArkWeb IDs preserve named refs only while identity and bounds match',()=>{
  const button = node('button',{text:'新建',accessibilityId:'100'})
  const root = node('rootWebArea',{},[button])
  const ref = read([root]).nodes[0].ref
  button.attributes.accessibilityId='950'
  assert.equal(resolveNode(read([root]).nodes,{ref}).names[0],'新建')
  button.attributes.text='移除'
  assert.throws(()=>resolveNode(read([root]).nodes,{ref}),/No current match/)
})

test('role disambiguates text and switch and ambiguous switches still stop',()=>{
  const label = node('Text',{text:'允许'})
  const toggle = node('switch',{text:'允许'})
  assert.equal(resolveNode(read([label,toggle]).nodes,{name:'允许',role:'switch'}).type,'switch')
  assert.throws(()=>resolveNode(read([label,toggle,toggle]).nodes,{name:'允许',role:'switch'}),/Multiple/)
})

test('changed controls preserve additional occurrences and state changes',()=>{
  const nav = node('button',{text:'设置'})
  const old = read([nav,node('switch',{text:'选项'})])
  const next = read([nav,nav,node('switch',{text:'选项',checked:'true'}),node('Text',{text:'配色'})])
  assert.deepEqual(newControls(old.nodes,next.nodes).map(n=>n.names[0]),['设置','选项','配色'])
})
