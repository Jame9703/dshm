import { parseArgs } from 'node:util'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { devices,select,capture,input,entryAbility,openApp } from './device.mjs'
import { inspect,scope,brief,resolveNode,center,newControls } from './layout.mjs'

const usages = {
  devices:'', see:'[--find substring] [--limit 40]', shot:'--out new.png',
  open:'--bundle NAME [--ability NAME] [--expect exact]',
  tap:'(--name exact [--role type] | --ref id | --at X,Y --view WIDTHxHEIGHT)',
  type:'(--name exact [--role type] | --ref id | --at X,Y --view WIDTHxHEIGHT) --value text',
  swipe:'--direction up|down|left|right [--ref area]', key:'--key Back|Home',
  wait:'(--expect exact | --gone exact) [--timeout 6]'
}
const help = Object.entries(usages).map(([k,v])=>'  '+k+' '+v).join('\n')+
  '\nDevice commands accept --device KEY. UI commands use the focused window or --bundle NAME.\n'+
  'Actions take --expect NAME or --gone NAME to verify, and never replay an input.'

const actionKeys = {tap:['name','role','ref','at','view'],type:['name','role','ref','at','view','value'],
  swipe:['direction','ref'],key:['key']}
const actionNames = Object.keys(actionKeys)
let target,attempted=false
const positive = (value,max) => /^\d+$/.test(value) && Number(value)>0 && Number(value)<=max

function parse(command,args) {
  const conditionKeys = ['expect','gone','timeout']
  const keys = command === 'devices' ? [] : ['device']
  if (!['devices','shot'].includes(command)) keys.push('bundle')
  if (command === 'see') keys.push('find','limit')
  if (command === 'shot') keys.push('out')
  if (command === 'open') keys.push('ability','expect','timeout')
  if (command === 'wait' || actionNames.includes(command)) keys.push(...conditionKeys)
  keys.push(...(actionKeys[command] || []))
  const { values:o } = parseArgs({args,options:Object.fromEntries(keys.map(k=>[k,{type:'string'}]))})
  if (Object.values(o).some(v=>!v.length || v.includes('\0'))) throw Error('Empty option value')
  if (o.expect && o.gone || command === 'wait' && !(o.expect || o.gone)) throw Error('Specify one expected or disappearing label')
  if (o.timeout && (!(o.expect || o.gone) || !positive(o.timeout,60))) throw Error('Timeout must be 1–60 seconds with a condition')
  if (o.limit && !positive(o.limit,500)) throw Error('Limit must be 1–500')
  if (command === 'shot' && !o.out) throw Error('Specify a new PNG path using --out')
  if (command === 'open' && !o.bundle) throw Error('Specify the installed app with --bundle')
  if (['tap','type'].includes(command)) {
    if (o.role && !o.name) throw Error('Use --role with --name')
    if ([o.name,o.ref,o.at].filter(Boolean).length!==1 || !!o.at!==!!o.view) throw Error('Choose one selector. Coordinates require --view WIDTHxHEIGHT.')
    if (command==='type' && !o.value) throw Error('Supply text using --value')
    if (o.value && /[\r\n]/.test(o.value)) throw Error('Only single-line input is supported')
  }
  if (command==='key' && !['Back','Home'].includes(o.key)) throw Error('Choose Back or Home')
  if (command==='swipe' && !['up','down','left','right'].includes(o.direction)) throw Error('Choose a swipe direction')
  return o
}

function snapshot(o) {
  const view = inspect(capture(target,'layout'),target)
  return {view, area:scope(view,o.bundle)}
}

function summary({view,area},o) {
  const q = o.find?.toLowerCase()
  const nodes = q ? area.nodes.filter(n=>[n.type,...n.names].some(s=>s?.toLowerCase().includes(q))) : area.nodes
  return {windows:view.windows, matched:nodes.length, nodes:nodes.slice(0,Number(o.limit || 40)).map(brief)}
}

function inRect([x,y],[l,t,r,b]) { return x>=l && y>=t && x<r && y<b }

function point(o,{view,area},win) {
  if (!o.at) return center(resolveNode(area.nodes,o).bounds)
  const pos = /^(\d+),(\d+)$/.exec(o.at)
  const size = /^(\d+)x(\d+)$/i.exec(o.view)
  const screen = view.screen
  if (!pos || !size || !screen || screen[0]!==0 || screen[1]!==0) throw Error('Cannot map screenshot to display coordinates')
  const [x,y] = pos.slice(1).map(Number)
  const [w,h] = size.slice(1).map(Number)
  if (x>=w || y>=h || Math.abs((w/h)/(screen[2]/screen[3])-1)>0.01) throw Error('Point or preview aspect ratio does not match the current full display')
  const pixel = [Math.floor(x*screen[2]/w),Math.floor(y*screen[3]/h)]
  if (!inRect(pixel,win.bounds)) throw Error('Point is outside the intended window')
  return pixel
}

function gesture(command,o,frame) {
  const {area,view} = frame
  if (area.windows.length!==1 || !(area.windows[0].focused || view.windows.length===1)) throw Error('No unique foreground window in scope. Use see to inspect current windows.')
  const win = area.windows[0]
  if (command === 'key') return ['keyEvent',o.key]
  if (command === 'swipe') {
    const bounds = o.ref ? resolveNode(area.nodes,o).bounds : (win.dialog?.bounds ?? win.bounds)
    const [x,y] = center(bounds)
    const dx = Math.floor((bounds[2]-bounds[0])*0.28), dy = Math.floor((bounds[3]-bounds[1])*0.28)
    const vectors = {up:[0,-dy],down:[0,dy],left:[-dx,0],right:[dx,0]}
    const [vx,vy] = vectors[o.direction]
    if (!vx && !vy) throw Error('Area is too small for a swipe')
    return ['swipe',x-vx,y-vy,x+vx,y+vy,700]
  }
  const coords = point(o,frame,win)
  return command === 'type' ? ['inputText',...coords,o.value] : ['click',...coords]
}

function condition(frame,o) {
  if (!frame.area.windows.length) return false
  const present = frame.area.nodes.some(n=>n.names.includes(o.expect || o.gone))
  return o.expect ? present : !present
}

async function main([command,...args]) {
  if (!command || ['help','--help','-h'].includes(command)) return {help}
  if (!Object.hasOwn(usages,command)) throw Error(help)
  const o = parse(command,args)
  const keys = devices()
  if (command === 'devices') return {devices:keys}
  target = select(keys,o.device || process.env.HDC_UI_TARGET)
  if (command === 'shot') {
    const bytes = capture(target,'screen')
    writeFileSync(o.out,bytes,{flag:'wx'})
    return {device:target,path:resolve(o.out),width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)}
  }
  let frame = snapshot(o)
  const before = frame.area.nodes
  if (command === 'see') return {device:target,...summary(frame,o)}
  const checking = !!(o.expect || o.gone)
  const alreadyMatched = checking && condition(frame,o)
  const foreground = () => frame.area.windows.some(w=>w.focused)
  if (command === 'open') {
    if (o.ability || !foreground()) {
      const ability = o.ability || entryAbility(target,o.bundle)
      attempted = true
      openApp(target,o.bundle,ability)
      frame = snapshot(o)
    }
  } else if (command !== 'wait') {
    const words = gesture(command,o,frame)
    attempted = true
    input(target,...words)
    frame = snapshot(o)
  }
  if (checking || command === 'open') {
    const deadline = Date.now()+Number(o.timeout || 6)*1000
    while ((checking && !condition(frame,o)) || (command==='open' && !foreground())) {
      if (Date.now() >= deadline) throw Object.assign(Error('Expected UI condition was not observed'),{lastView:summary(frame,{limit:12})})
      await delay(180)
      frame = snapshot(o)
    }
    return {device:target,action:command,result:checking ? 'condition-observed' : 'foreground-observed',alreadyMatched,expect:o.expect,gone:o.gone,windows:frame.area.windows}
  }
  const changed = newControls(before,frame.area.nodes)
  const changedSet = new Set(changed)
  const prioritized = [...changed,...frame.area.nodes.filter(n=>!changedSet.has(n))]
  const result = summary({...frame,area:{...frame.area,nodes:prioritized}},{limit:20})
  return {device:target,action:command,result:'input-issued',newOrChanged:changed.length,...result}
}

try { console.log(JSON.stringify(await main(process.argv.slice(2)))) }
catch (e) {
  console.error(JSON.stringify({error:e.message,device:target,inputAttempted:attempted,candidates:e.candidates,lastView:e.lastView}))
  process.exitCode=1
}
