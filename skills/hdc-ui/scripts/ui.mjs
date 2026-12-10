import { parseArgs } from 'node:util'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { devices,select,capture,input,entryAbility,openApp,layout,targetKey,windowFocus } from './device.mjs'
import { inspect,scope,brief,resolveNode,center,newControls } from './layout.mjs'
import { frameToken,readFrame } from './frame.mjs'
import { readSteps } from './steps.mjs'

const usages = {
  devices:'', see:'[--find substring] [--limit 40]', shot:'--out new.png',
  open:'--bundle NAME [--ability NAME] [--expect exact]',
  tap:'(--name exact [--role type] | --ref id | --at X,Y (--view WIDTHxHEIGHT | --frame TOKEN))',
  type:'(--name exact [--role type] | --ref id | --at X,Y --view WIDTHxHEIGHT) --value text',
  swipe:'--direction up|down|left|right [--ref area]', key:'--key Back|Home',
  wait:'(--expect exact | --gone exact) [--timeout 6]',
  run:'--file path.json'
}
const help = Object.entries(usages).map(([k,v])=>'  '+k+' '+v).join('\n')+
  '\nDevice commands accept --device KEY. UI commands use the focused window or --bundle NAME.\n'+
  'Actions take --expect NAME or --gone NAME to verify, and never replay an input.'

const actionKeys = {tap:['name','role','ref','at','view','frame'],type:['name','role','ref','at','view','value'],
  swipe:['direction','ref'],key:['key']}
const actionNames = Object.keys(actionKeys)
let target,attempted=false
let previousFrame
const abilities = new Map()
const positive = (value,max) => /^\d+$/.test(value) && Number(value)>0 && Number(value)<=max

function parse(command,args) {
  const conditionKeys = ['expect','gone','timeout']
  const keys = command === 'devices' ? [] : ['device']
  if (!['devices','shot','run'].includes(command)) keys.push('bundle')
  if (command === 'see') keys.push('find','limit')
  if (command === 'shot') keys.push('out')
  if (command === 'run') keys.push('file')
  if (command === 'open') keys.push('ability','expect','timeout')
  if (command === 'wait' || actionNames.includes(command)) keys.push(...conditionKeys)
  keys.push(...(actionKeys[command] || []))
  const options = Object.fromEntries(keys.map(k=>[k,{type:'string'}]))
  if (actionNames.includes(command)) options['no-readback']={type:'boolean'}
  const { values:o } = parseArgs({args,options})
  if (Object.values(o).some(v=>typeof v==='string' && (!v.length || v.includes('\0')))) throw Error('Empty option value')
  if (o.expect && o.gone || command === 'wait' && !(o.expect || o.gone)) throw Error('Specify one expected or disappearing label')
  if (o.timeout && (!(o.expect || o.gone) || !positive(o.timeout,60))) throw Error('Timeout must be 1–60 seconds with a condition')
  if (o.limit && !positive(o.limit,500)) throw Error('Limit must be 1–500')
  if (o['no-readback'] && (o.expect || o.gone)) throw Error('Verification requires readback')
  if (command === 'shot' && !o.out) throw Error('Specify a new PNG path using --out')
  if (command === 'run' && !o.file) throw Error('Specify a steps file using --file')
  if (command === 'open' && !o.bundle) throw Error('Specify the installed app with --bundle')
  if (['tap','type'].includes(command)) {
    if (o.role && !o.name) throw Error('Use --role with --name')
    if ([o.name,o.ref,o.at].filter(Boolean).length!==1 ||
      Number(!!o.view)+Number(!!o.frame)!==Number(!!o.at)) throw Error('Choose one selector. Coordinates require --view or --frame.')
    if (o.at) coordinates(o.at)
    if (o.view && !/^\d+x\d+$/i.test(o.view)) throw Error('Use --view WIDTHxHEIGHT')
    if (command==='type' && !o.value) throw Error('Supply text using --value')
    if (o.value && /[\r\n]/.test(o.value)) throw Error('Only single-line input is supported')
  }
  if (command==='key' && !['Back','Home'].includes(o.key)) throw Error('Choose Back or Home')
  if (command==='swipe' && !['up','down','left','right'].includes(o.direction)) throw Error('Choose a swipe direction')
  return o
}

function snapshot(o) {
  const view = inspect(layout(target),target)
  previousFrame = {view, time:performance.now()}
  return {view, area:scope(view,o.bundle)}
}

function beforeAction(command,o,batch) {
  if (batch && command==='tap' && !o.at && previousFrame && performance.now()-previousFrame.time<350) {
    const {view} = previousFrame
    const area = scope(view,o.bundle)
    const win = area.windows.find(w=>w.focused)
    if (win) {
      const focus = windowFocus(target)
      if (focus?.window === win.window && focus.bounds.every((v,i)=>v===win.bounds[i])) return {view,area}
    }
  }
  return snapshot(o)
}

function summary({view,area},o) {
  const q = o.find?.toLowerCase()
  const nodes = q ? area.nodes.filter(n=>[n.type,...n.names].some(s=>s?.toLowerCase().includes(q))) : area.nodes
  const window = area.windows.length===1 ? area.windows[0] : undefined
  return {windows:view.windows, frame:frameToken(window,target), matched:nodes.length,
    nodes:nodes.slice(0,Number(o.limit || 40)).map(brief)}
}

function inRect([x,y],[l,t,r,b]) { return x>=l && y>=t && x<r && y<b }

function coordinates(text) {
  const pos = /^(\d+),(\d+)$/.exec(text)?.slice(1).map(Number)
  if (!pos?.every(Number.isSafeInteger)) throw Error('Invalid coordinate. Use X,Y.')
  return pos
}

function point(o,{view,area},win) {
  if (!o.at) return center(resolveNode(area.nodes,o).bounds)
  const size = /^(\d+)x(\d+)$/i.exec(o.view)
  const screen = view.screen
  if (!size || !screen || screen[0]!==0 || screen[1]!==0) throw Error('Cannot map screenshot to display coordinates')
  const [x,y] = coordinates(o.at)
  const [w,h] = size.slice(1).map(Number)
  if (x>=w || y>=h || Math.abs((w/h)/(screen[2]/screen[3])-1)>0.01) throw Error('Point or preview aspect ratio does not match the current full display')
  const pixel = [Math.floor(x*screen[2]/w),Math.floor(y*screen[3]/h)]
  if (!inRect(pixel,win.bounds)) throw Error('Point is outside the intended window')
  return pixel
}

function gesture(command,o,frame) {
  const {area,view} = frame
  const focused = area.windows.filter(w=>w.focused)
  const win = focused.length===1 ? focused[0] : (view.windows.length===1 ? area.windows[0] : undefined)
  if (!win) throw Error('No unique foreground window in scope. Use see to inspect current windows.')
  const current = {...frame,area:{windows:[win],nodes:area.nodes.filter(n=>n.win===win)}}
  if (command === 'key') return ['keyEvent',o.key]
  if (command === 'swipe') {
    const bounds = o.ref ? resolveNode(current.area.nodes,o).bounds : (win.dialog?.bounds ?? win.bounds)
    const [x,y] = center(bounds)
    const dx = Math.floor((bounds[2]-bounds[0])*0.28), dy = Math.floor((bounds[3]-bounds[1])*0.28)
    const vectors = {up:[0,-dy],down:[0,dy],left:[-dx,0],right:[dx,0]}
    const [vx,vy] = vectors[o.direction]
    if (!vx && !vy) throw Error('Area is too small for a swipe')
    return ['swipe',x-vx,y-vy,x+vx,y+vy,700]
  }
  const coords = point(o,current,win)
  return command === 'type' ? ['inputText',...coords,o.value] : ['click',...coords]
}

function condition(frame,o) {
  if (!frame.area.windows.some(w=>w.focused)) return false
  const present = frame.area.nodes.some(n=>n.win.focused && n.names.includes(o.expect || o.gone))
  return o.expect ? present : !present
}

async function verify(o,frame,alreadyMatched) {
  const deadline = Date.now()+Number(o.timeout || 6)*1000
  while (!condition(frame,o)) {
    if (Date.now() >= deadline) throw Object.assign(Error('Expected UI condition was not observed'),{lastView:summary(frame,{limit:12})})
    await delay(180)
    frame = snapshot(o)
  }
  return {result:'condition-observed',alreadyMatched,expect:o.expect,gone:o.gone,windows:frame.area.windows}
}

async function execute(command,o,batch) {
  if (command === 'shot') {
    const bytes = capture(target,'screen')
    writeFileSync(o.out,bytes,{flag:'wx'})
    return {device:target,path:resolve(o.out),width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)}
  }
  const checking = !!(o.expect || o.gone)
  if (command === 'open') {
    previousFrame = undefined
    const ability = o.ability || abilities.get(o.bundle) || entryAbility(target,o.bundle)
    attempted = true
    let ack
    try { ack = openApp(target,o.bundle,ability) }
    catch (error) { abilities.delete(o.bundle); throw error }
    if (!o.ability) abilities.set(o.bundle,ability)
    const launch = { mode:ack.match(/^StartMode:\s*(\w+)/m)?.[1], waitMs:Number(ack.match(/^WaitTime:\s*(\d+)/m)?.[1]) || undefined }
    return {bundle:o.bundle,launch,...(checking ? await verify(o,snapshot(o)) : {result:'launch-confirmed'})}
  }
  if (o.frame) {
    previousFrame = undefined
    const xy = coordinates(o.at)
    const bundle = readFrame(o.frame,target,xy,windowFocus(target))
    if (o.bundle && o.bundle!==bundle) throw Error('Frame belongs to another app')
    attempted = true
    input(target,'click',...xy)
    const scoped = o.gone ? {...o,bundle} : o
    return checking ? verify(scoped,snapshot(scoped)) : {result:'input-issued'}
  }
  let frame = beforeAction(command,o,batch)
  const before = frame.area.nodes
  if (command === 'see') return summary(frame,o)
  const alreadyMatched = checking && condition(frame,o)
  if (command !== 'wait') {
    const words = gesture(command,o,frame)
    attempted = true
    previousFrame = undefined
    input(target,...words)
    if (o['no-readback']) return {result:'input-issued'}
    if (o.gone && !o.bundle) o={...o,bundle:frame.area.windows[0].bundle}
    frame = snapshot(o)
  }
  if (checking) return verify(o,frame,alreadyMatched)
  const changed = newControls(before,frame.area.nodes)
  const changedSet = new Set(changed)
  const prioritized = [...changed,...frame.area.nodes.filter(n=>!changedSet.has(n))]
  const result = summary({...frame,area:{...frame.area,nodes:prioritized}},{limit:20})
  return {result:'input-issued',newOrChanged:changed.length,...result}
}

async function main([command,...args]) {
  if (!command || ['help','--help','-h'].includes(command)) return {help}
  if (!Object.hasOwn(usages,command)) throw Error(help)
  const o = parse(command,args)
  if (command==='devices') return {devices:devices()}
  const batch = command==='run'
  const steps = batch ? readSteps(o.file).map(([name,...argv],index)=>{
    try { return [name,parse(name,argv)] }
    catch (error) { throw Object.assign(error,{failedStep:index+1}) }
  }) : [[command,o]]
  const explicit = o.device || process.env.HDC_UI_TARGET
  target = explicit ? targetKey(explicit) : select(devices())
  const completed = []
  for (const [action,options] of steps) {
    attempted = false
    const start = performance.now()
    try {
      const result = await execute(action,options,batch)
      completed.push({action,elapsedMs:Math.round(performance.now()-start),...result})
    } catch (error) {
      if (command==='run') Object.assign(error,{failedStep:completed.length+1,completed})
      throw error
    }
  }
  return command==='run' ? {device:target,steps:completed} : {device:target,...completed[0]}
}

try { console.log(JSON.stringify(await main(process.argv.slice(2)))) }
catch (e) {
  console.error(JSON.stringify({error:e.message,device:target,inputAttempted:attempted,candidates:e.candidates,
    lastView:e.lastView,failedStep:e.failedStep,completed:e.completed}))
  process.exitCode=1
}
