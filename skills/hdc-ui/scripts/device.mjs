import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const binary = process.env.HDC_BIN || process.env.DSHM_HDC || 'hdc'

function hdc(args,cwd) {
  const r = spawnSync(binary,args,{cwd,encoding:'utf8',timeout:12000,windowsHide:true,maxBuffer:4*1024*1024})
  if (r.error) throw Error('HDC '+(r.error.code || r.error.message)+' (check HDC_BIN, PATH and device connection)')
  const output = (r.stdout+'\n'+r.stderr).trim()
  if (r.status !== 0 || /^\s*\[(?:Fail|Error)\]/im.test(output)) throw Error(output.slice(-700) || 'HDC failed')
  return output
}

export function devices() {
  const out = hdc(['list','targets'])
  if (out === '[Empty]') return []
  if (!out) throw Error('HDC server returned no response')
  const keys = out.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)
  if (keys.some(k=>!/^[-\w.:\[\]%]+$/.test(k) || k.startsWith('-'))) throw Error('Unexpected list targets output: '+out.slice(0,200))
  return keys
}

export function select(keys,requested) {
  if (requested && keys.includes(requested)) return requested
  if (!requested && keys.length === 1) return keys[0]
  if (!keys.length) throw Error('No devices online. Check USB debugging or connect the intended wireless device with hdc tconn.')
  throw Error('Select a connected device using --device. Available: '+keys.join(', '))
}

// The host passes one remote command argument. Quote values for the device shell too.
export function quote(value) { return "'"+String(value).replaceAll("'","'\\''")+"'" }

function shell(target,words) {
  const marker = '__hdc_ui_status__'
  const cmd = words.map(quote).join(' ')+'; echo '+marker+'$?'
  const output = hdc(['-t',target,'shell',cmd])
  const status = output.match(/__hdc_ui_status__(\d+)\s*$/)
  const message = output.slice(0,status?.index ?? output.length).trim()
  if (!status || status[1] !== '0' || /^(?:error\b|fail(?:ed|ure)?\b|usage\s*:|missing parameter|illegal\b|invalid\b)/im.test(message)) {
    throw Error(message.slice(0,550) || 'Device did not confirm command completion')
  }
  return message
}

export function input(target,...args) { shell(target,['uitest','uiInput',...args]) }

export function resolveEntry(info) {
  const modules = info.hapModuleInfos ?? []
  const named = modules.filter(m=>info.entryModuleName && m.moduleName===info.entryModuleName)
  const entries = named.length ? named : modules.filter(m=>m.moduleType===1 || m.moduleType==='entry')
  if (entries.length===1) {
    const ability = entries[0].mainElementName || entries[0].mainAbility
    if (ability) return ability
  }
  throw Error('No unique entry ability. Supply --ability explicitly.')
}

export function entryAbility(target,bundle) {
  const out = shell(target,['bm','dump','-n',bundle])
  const start = out.indexOf('{')
  if (start < 0) throw Error('Bundle metadata unavailable. Check the bundle identifier.')
  return resolveEntry(JSON.parse(out.slice(start)))
}

export function openApp(target,bundle,ability) {
  shell(target,['aa','start','-b',bundle,'-a',ability])
}

export function capture(target,kind) {
  const layout = kind === 'layout'
  const name = layout ? 'frame.json' : 'frame.png'
  const dir = mkdtempSync(join(tmpdir(),'hdc-ui-'))
  const local = join(dir,name)
  const remote = '/data/local/tmp/hdc-ui-'+randomUUID()+(layout ? '.json' : '.png')
  try {
    shell(target,['uitest', layout ? 'dumpLayout' : 'screenCap','-p',remote])
    hdc(['-t',target,'file','recv',remote,name],dir)
    const bytes = readFileSync(local)
    if (layout) return JSON.parse(bytes.toString('utf8'))
    if (bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') throw Error('Invalid PNG capture')
    return bytes
  } finally {
    try { shell(target,['rm','-f',remote]) } catch { /* disconnect during cleanup */ }
    try { unlinkSync(local) } catch (e) { if (e.code !== 'ENOENT') throw e }
    rmdirSync(dir)
  }
}
