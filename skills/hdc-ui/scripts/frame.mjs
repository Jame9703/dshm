const validForMs = 20000

export function frameToken(window, target) {
  if (!window?.focused || !/^\d+$/.test(window.window)) return undefined
  const hitArea = window.dialog?.bounds ?? window.bounds
  return Buffer.from(JSON.stringify([target,window.bundle,window.window,window.bounds,hitArea,Date.now()])).toString('base64url')
}

function inBounds([x,y],[l,t,r,b]) { return x>=l && y>=t && x<r && y<b }

export function readFrame(token, target, xy, state, now = Date.now()) {
  let frame
  try { frame = JSON.parse(Buffer.from(token,'base64url').toString('utf8')) } catch {}
  if (!Array.isArray(frame) || frame.length!==6) throw Error('Invalid frame. Run see again.')
  const [device,bundle,window,bounds,hitArea,time] = frame
  const rect = r => Array.isArray(r) && r.length===4 && r.every(Number.isSafeInteger)
  if (device!==target || typeof bundle!=='string' || !rect(bounds) || !rect(hitArea) ||
    !Number.isSafeInteger(time) || now<time || now-time>validForMs) throw Error('Frame is expired or belongs to another device. Run see again.')
  if (!state || state.window!==window || state.bounds.some((v,i)=>v!==bounds[i]))
    throw Error('Foreground window moved or changed. Run see again.')
  if (!inBounds(xy,bounds) || !inBounds(xy,hitArea)) throw Error('Point is outside the observed window or dialog')
  return bundle
}
