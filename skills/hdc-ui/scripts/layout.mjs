import { createHash } from 'node:crypto'

export function rect(value) {
  const match = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(value ?? '')
  if (!match) return null
  const [l,t,r,b] = match.slice(1).map(Number)
  return r > l && b > t ? [l,t,r,b] : null
}

function intersect(a,b) {
  const c = [Math.max(a[0],b[0]), Math.max(a[1],b[1]), Math.min(a[2],b[2]), Math.min(a[3],b[3])]
  return c[0] < c[2] && c[1] < c[3] ? c : null
}

export function inspect(tree, target) {
  const roots = Array.isArray(tree) ? tree : tree.attributes?.bundleName ? [tree] : tree.children
  if (!Array.isArray(roots)) throw Error('Unrecognized dumpLayout format')
  const windows = []
  const nodes = []
  for (const root of roots) {
    const a = root.attributes ?? {}
    const bounds = rect(a.bounds)
    if (!bounds || a.visible === 'false' || (a.displayId && a.displayId !== '0')) continue
    const win = { bundle: a.bundleName, window: a.hostWindowId, focused: a.focused === 'true', bounds }
    windows.push(win)
    function walk(node, clip, enabled, path, web = false, dialog = null) {
      const a = node.attributes ?? {}
      web ||= a.type === 'rootWebArea'
      // ArkWeb reports zero opacity even on painted controls. Its virtual
      // zero-sized, invisible containers can have visible descendants.
      if (!web && (a.visible === 'false' || Number(a.opacity || 1) === 0)) return
      const bounds = rect(a.bounds)
      const visible = a.visible !== 'false' && bounds && intersect(bounds,clip)
      if (visible && /^(dialog|alertDialog)$/i.test(a.type)) {
        dialog = path
        win.dialog = { path, bounds:visible }
      }
      enabled = enabled && a.enabled !== 'false'
      const names = [...new Set([a.text, a.description, a.id, a.key, a.hint].filter(Boolean))]
      const actions = ['clickable','longClickable','scrollable','checkable'].filter(k => a[k] === 'true')
      if (visible && (names.length || actions.length || /TextInput|TextArea|textField|EditText/i.test(a.type))) {
        // ArkWeb can assign new accessibility IDs on every layout dump.
        // Named web controls retain their window, tree path, label and hit box.
        const id = web && names.length ? null : a.accessibilityId
        const identity = [target,win.bundle,win.window,path,id,a.type,names,visible]
        const ref = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,14)
        const state = ['checked','selected','focused'].filter(k => a[k] === 'true')
        nodes.push({ ref, type:a.type, names, actions, state, enabled, bounds:visible, win, dialog })
      }
      const next = a.clip === 'true' && bounds ? visible : clip
      if (next) (node.children ?? []).forEach((child,i) => walk(child,next,enabled,path+'.'+i,web,dialog))
    }
    walk(root,bounds,true,'0')
  }
  return { windows,nodes,screen:Array.isArray(tree) ? null : rect(tree.attributes?.bounds) }
}

export function scope(view, bundle) {
  let windows = view.windows.filter(w => bundle ? w.bundle === bundle : w.focused)
  if (!bundle && !windows.length && view.windows.length === 1) windows = view.windows
  return { windows, nodes:view.nodes.filter(n => windows.includes(n.win) && (!n.win.dialog || n.win.dialog.path===n.dialog)) }
}

export function brief(n) {
  return { ref:n.ref, type:n.type, names:n.names.map(s=>s.slice(0,120)), bounds:n.bounds,
    ...(n.enabled && n.actions.includes('clickable') ? {at:center(n.bounds).join(',')} : {}),
    ...(n.actions.length ? {actions:n.actions} : {}), ...(n.enabled ? {} : {disabled:true}),
    ...(n.state.length ? {state:n.state} : {}) }
}

export function resolveNode(nodes, options) {
  const matches = nodes.filter(n => options.ref ? n.ref === options.ref :
    n.names.includes(options.name) && (!options.role || options.role === n.type))
  if (matches.length !== 1) {
    const error = Error(matches.length ? 'Multiple matches. Choose a ref from candidates.' : 'No current match. Inspect the window again.')
    error.candidates = matches.slice(0,10).map(brief)
    throw error
  }
  if (!matches[0].enabled) throw Error('Control is disabled')
  return matches[0]
}

export function center([l,t,r,b]) { return [Math.floor((l+r)/2),Math.floor((t+b)/2)] }

export function newControls(before,after) {
  // Count occurrences so that a second copy of a label is still reported.
  const counts = new Map()
  function signature(n) {
    return JSON.stringify([n.win.bundle,n.win.window,n.type,n.names,n.enabled,n.state])
  }
  for (const n of before) {
    const key = signature(n)
    counts.set(key,(counts.get(key) || 0)+1)
  }
  return after.filter(n=>{
    if (!n.names.length) return false
    const key = signature(n)
    const count = counts.get(key) || 0
    if (!count) return true
    counts.set(key,count-1)
    return false
  })
}
