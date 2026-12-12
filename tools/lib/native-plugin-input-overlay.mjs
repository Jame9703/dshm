import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export const nativePluginInputOverlayFile =
  'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js';

const COMPONENT_ANCHOR = 'const InputBar=(0,react.memo)(function InputBar({';
const SLOT_ANCHOR = 'children:renderSlot(`conversation.input.overlay`,{})';
const COMPONENT_MARK = '/* DSHM_NATIVE_INPUT_OVERLAY_COMPONENT */';
const BINDING_MARK = '/* DSHM_NATIVE_INPUT_OVERLAY_BINDING */';
const SLOT_MARK = '/* DSHM_NATIVE_INPUT_OVERLAY_SLOT */';
const REACT_DOM_BINDING = 'let react_dom=require("react-dom")';
const REACT_JSX_BINDING = 'let react_jsx_runtime=require("react/jsx-runtime")';
const INPUT_OVERLAY_HORIZONTAL_GUTTER = 16;
const INPUT_OVERLAY_VERTICAL_GUTTER = 16;
const INPUT_OVERLAY_BOTTOM_GUTTER = 48;

function replaceUnique(source, marker, anchor, replacement, label) {
  if (source.includes(marker)) return source;
  const count = source.split(anchor).length - 1;
  if (count !== 1) {
    throw new Error(`[pack-core] Native input-overlay ${label} anchor changed: hits=${count}, expected 1`);
  }
  return source.replace(anchor, () => replacement);
}

function readDshmNativeInput() {
  const state = globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_STATE__;
  if (state !== null && typeof state === 'object' && typeof state.sessionId === 'string'
    && typeof state.draft === 'string' && Number.isSafeInteger(state.draftRev)
    && typeof state.busy === 'boolean') return state;
  return EMPTY_DSHM_INPUT;
}

function subscribeDshmNativeInput(listener) {
  const handle = () => listener();
  window.addEventListener('dshm-native-input-overlay-state', handle);
  return () => window.removeEventListener('dshm-native-input-overlay-state', handle);
}

function dshmFiberFor(node) {
  const keys = Object.keys(node);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].startsWith('__reactFiber$') || keys[i].startsWith('__reactInternalInstance$')) return node[keys[i]];
  }
  return null;
}

function dshmBelongsToOverlay(node, owner) {
  let fiber = dshmFiberFor(node);
  for (let depth = 0; fiber !== null && depth < 256; depth++) {
    if (fiber.stateNode === owner) return true;
    if (fiber.tag === 3) return false;
    fiber = fiber.return;
  }
  return false;
}

function dshmPortalOwnedByOverlay(portal, owner) {
  if (dshmBelongsToOverlay(portal, owner)) return true;
  if (typeof portal.querySelectorAll !== 'function') return false;
  const descendants = portal.querySelectorAll('*');
  for (let i = 0; i < descendants.length; i++) {
    if (dshmBelongsToOverlay(descendants[i], owner)) return true;
  }
  return false;
}

function dshmHideUnownedCardChildren(root) {
  if (root === null || root.children === undefined) return;
  const children = root.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (dshmBelongsToOverlay(child, root)) continue;
    if (child.style !== undefined && typeof child.style.setProperty === 'function') {
      child.style.setProperty('display', 'none', 'important');
      child.style.setProperty('visibility', 'hidden', 'important');
    }
    if (typeof child.setAttribute === 'function') child.setAttribute('aria-hidden', 'true');
  }
}

function dshmSafeDomPortalFallback(portal, cardRect) {
  const candidate = portal.matches('[role="dialog"],[role="listbox"],[role="menu"],[popover]')
    ? portal : portal.querySelector('[role="dialog"],[role="listbox"],[role="menu"],[popover]');
  if (candidate === null || candidate.getAttribute('aria-modal') === 'true') return false;
  const bounds = candidate.getBoundingClientRect();
  const viewportArea = Math.max(1, window.innerWidth * window.innerHeight);
  const candidateArea = Math.max(0, bounds.width * bounds.height);
  if (candidateArea >= viewportArea * 0.35 || bounds.width <= 0 || bounds.height <= 0) return false;
  const horizontalGap = Math.max(0, Math.max(cardRect.left - bounds.right, bounds.left - cardRect.right));
  const verticalGap = Math.max(0, Math.max(cardRect.top - bounds.bottom, bounds.top - cardRect.bottom));
  return horizontalGap <= 600 && verticalGap <= 600;
}

function dshmFixedContainingBlock(element) {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.transform !== 'none' || style.perspective !== 'none' || style.filter !== 'none'
      || /paint|layout|strict|content/.test(style.contain)
      || /transform|perspective|filter/.test(style.willChange)) return parent;
  }
  return null;
}

function dshmSetViewportRect(element, left, top, width, height) {
  const containing = dshmFixedContainingBlock(element);
  let scaleX = 1;
  let scaleY = 1;
  let originX = 0;
  let originY = 0;
  if (containing !== null) {
    const rect = containing.getBoundingClientRect();
    scaleX = containing.offsetWidth > 0 ? rect.width / containing.offsetWidth : 1;
    scaleY = containing.offsetHeight > 0 ? rect.height / containing.offsetHeight : 1;
    if (!Number.isFinite(scaleX) || scaleX <= 0) scaleX = 1;
    if (!Number.isFinite(scaleY) || scaleY <= 0) scaleY = 1;
    originX = rect.left + containing.clientLeft * scaleX - containing.scrollLeft * scaleX;
    originY = rect.top + containing.clientTop * scaleY - containing.scrollTop * scaleY;
  }
  element.style.position = 'fixed';
  element.style.right = 'auto';
  element.style.bottom = 'auto';
  element.style.left = `${(left - originX) / scaleX}px`;
  element.style.top = `${(top - originY) / scaleY}px`;
  element.style.width = `${width / scaleX}px`;
  if (height !== undefined) element.style.height = `${height / scaleY}px`;
  element.style.maxWidth = `${Math.max(0, window.innerWidth - INPUT_OVERLAY_HORIZONTAL_GUTTER) / scaleX}px`;
  element.style.maxHeight = `${Math.max(0, window.innerHeight - INPUT_OVERLAY_VERTICAL_GUTTER - INPUT_OVERLAY_BOTTOM_GUTTER) / scaleY}px`;
}

function dshmSetViewportPosition(element, left, top, width) {
  dshmSetViewportRect(element, left, top, width, undefined);
}

function DshmNativeInputOverlay({ sessionId, useInput, inputActions, renderSlot }) {
  const state = react.useSyncExternalStore(subscribeDshmNativeInput, readDshmNativeInput, readDshmNativeInput);
  const enabled = globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__ === 'input-overlay'
    && sessionId === globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__
    && state.sessionId === sessionId && sessionId.length > 0;

  const binding = react.useMemo(() => ({
    mode: 'input-overlay',
    sessionId,
    snapshot() {
      const root = document.querySelector('[data-dshm-native-input-overlay]');
      if (root === null) {
        return { sessionId, ready: false, error: 'input-overlay-missing', rootRect: null, controls: [], portals: [] };
      }
      dshmHideUnownedCardChildren(root);
      const rootRect = root.getBoundingClientRect();
      const portals = [];
      const bodyChildren = document.body === null ? [] : document.body.children;
      const appRoot = document.getElementById('root');
      for (let i = 0; i < bodyChildren.length; i++) {
        const portal = bodyChildren[i];
        if (portal === root || portal.contains(root) || root.contains(portal)
          || portal === appRoot || appRoot !== null && portal.contains(appRoot)) continue;
        if (!dshmPortalOwnedByOverlay(portal, root) && !dshmSafeDomPortalFallback(portal, rootRect)) continue;
        if (portal.getAttribute('data-dshm-native-input-overlay-portal') !== sessionId) {
          portal.setAttribute('data-dshm-native-input-overlay-portal', sessionId);
        }
        const rect = portal.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && window.innerWidth > 0 && window.innerHeight > 0) {
          const width = Math.min(rect.width, Math.max(0, window.innerWidth - INPUT_OVERLAY_HORIZONTAL_GUTTER));
          const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
          const availableHeight = Math.max(0, window.innerHeight - INPUT_OVERLAY_VERTICAL_GUTTER - INPUT_OVERLAY_BOTTOM_GUTTER);
          const top = Math.max(8, Math.min(rect.top, window.innerHeight - Math.min(rect.height, availableHeight) - INPUT_OVERLAY_BOTTOM_GUTTER));
          if (Math.abs(left - rect.left) > 1 || Math.abs(top - rect.top) > 1
            || Math.abs(width - rect.width) > 1 || getComputedStyle(portal).position !== 'fixed') {
            dshmSetViewportPosition(portal, left, top, width);
          }
        }
        portals.push(portal);
      }
      const controls = [];
      const scopes = [root, ...portals];
      const controlSelector = 'button,a,input,select,textarea,[role="button"],[tabindex]:not([tabindex="-1"])';
      for (let scopeIndex = 0; scopeIndex < scopes.length; scopeIndex++) {
        const items = scopes[scopeIndex].querySelectorAll(controlSelector);
        for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
          const item = items[itemIndex];
          const rect = item.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) continue;
          controls.push({
            id: item.id || item.getAttribute('aria-label') || item.getAttribute('data-testid') || `control-${controls.length + 1}`,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
          });
        }
      }
      return {
        sessionId,
        ready: controls.length > 0,
        error: controls.length > 0 ? '' : 'input-overlay-empty',
        rootRect: { x: rootRect.x, y: rootRect.y, width: rootRect.width, height: rootRect.height },
        controls,
        portals: portals.map(portal => {
          const rect = portal.getBoundingClientRect();
          let left = rect.left;
          let top = rect.top;
          let right = rect.right;
          let bottom = rect.bottom;
          const descendants = portal.querySelectorAll('*');
          for (let i = 0; i < descendants.length; i++) {
            const childRect = descendants[i].getBoundingClientRect();
            if (childRect.width <= 0 || childRect.height <= 0) continue;
            left = Math.min(left, childRect.left);
            top = Math.min(top, childRect.top);
            right = Math.max(right, childRect.right);
            bottom = Math.max(bottom, childRect.bottom);
          }
          return {
            id: portal.getAttribute('role') || portal.getAttribute('data-testid') || 'portal',
            rect: { x: left, y: top, width: right - left, height: bottom - top }
          };
        })
      };
    },
    setAnchor(anchor) {
      const root = document.querySelector('[data-dshm-native-input-overlay]');
      if (root === null || anchor === null || typeof anchor !== 'object'
        || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)
        || !Number.isFinite(anchor.width) || !Number.isFinite(anchor.height)
        || anchor.width <= 0 || anchor.height <= 0) return false;
      dshmSetViewportRect(root, anchor.x, anchor.y, anchor.width, anchor.height);
      return true;
    }
  }), [sessionId]);

  react.useLayoutEffect(() => {
    if (!enabled) return undefined;
    globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_CLIENT__ = binding;
    const initialAnchor = globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_ANCHOR__;
    if (initialAnchor !== undefined && initialAnchor !== null) binding.setAnchor(initialAnchor);
    binding.snapshot();
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(records => {
        const relevant = records.some(record => {
          if (record.type === 'childList') return true;
          const target = record.target;
          return target instanceof Element && target.closest('[data-dshm-native-input-overlay-portal]') !== null;
        });
        if (relevant) binding.snapshot();
      }) : null;
    if (observer !== null && document.body !== null) {
      observer.observe(document.body, { attributes: true, attributeFilter: ['style'], childList: true, subtree: true });
    }
    const onResize = () => binding.snapshot();
    window.addEventListener('resize', onResize);
    return () => {
      if (observer !== null) observer.disconnect();
      window.removeEventListener('resize', onResize);
      if (globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_CLIENT__ === binding) {
        delete globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_CLIENT__;
      }
      const tag = `[data-dshm-native-input-overlay-portal="${sessionId}"]`;
      for (const portal of document.querySelectorAll(tag)) {
        portal.removeAttribute('data-dshm-native-input-overlay-portal');
      }
    };
  }, [enabled, binding]);

  if (!enabled) return null;

  const api = globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY__;
  const nativeActions = {
    captureInsertion() {
      if (!enabled || api === null || typeof api !== 'object' || typeof api.captureInputOverlay !== 'function') return null;
      try {
        const snapshot = api.captureInputOverlay();
        if (typeof snapshot !== 'string' || snapshot.length === 0) return null;
        const captured = JSON.parse(snapshot);
        const valid = captured !== null && captured.sessionId === sessionId
          && typeof captured.text === 'string' && Number.isSafeInteger(captured.serial)
          && Number.isSafeInteger(captured.draftRev) && Number.isSafeInteger(captured.start)
          && Number.isSafeInteger(captured.end) && Number.isSafeInteger(captured.selectionStart)
          && Number.isSafeInteger(captured.selectionEnd);
        if (!valid) return null;
        return Object.freeze({
          start: Math.min(captured.selectionStart, captured.selectionEnd),
          end: Math.max(captured.selectionStart, captured.selectionEnd),
          draftRev: captured.draftRev,
          __dshmNativeSnapshot: snapshot
        });
      } catch (error) {
        return null;
      }
    },
    insertText(text, span) {
      if (!enabled || typeof text !== 'string' || span === null || typeof span !== 'object'
        || typeof span.__dshmNativeSnapshot !== 'string' || api === null || typeof api !== 'object'
        || typeof api.insertInputOverlayText !== 'function') return false;
      try {
        return api.insertInputOverlayText(span.__dshmNativeSnapshot, text) === true;
      } catch (error) {
        return false;
      }
    }
  };
  const nativeUseInput = selector => {
    const current = readDshmNativeInput();
    if (current.sessionId !== sessionId) return undefined;
    return selector({ ...current, phase: current.busy ? 'sending' : 'plain' });
  };
  const owner = { sessionId, useInput: nativeUseInput, inputActions: nativeActions };
  const initialAnchor = globalThis.__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_ANCHOR__;
  const rootStyle = initialAnchor !== undefined && initialAnchor !== null
    ? {
      position: 'fixed', left: `${initialAnchor.x}px`, top: `${initialAnchor.y}px`,
      width: `${initialAnchor.width}px`, height: `${initialAnchor.height}px`, overflow: 'visible', zIndex: 90
    }
    : { position: 'fixed', left: '0px', top: '0px', width: '0px', height: '0px', overflow: 'visible', zIndex: 90 };
  const portal = react_jsx_runtime.jsx('div', {
    className: InputBar_module_css_default.overlayAnchor,
    'data-dshm-native-input-overlay': sessionId,
    'data-composer-card': true,
    style: rootStyle,
    children: renderSlot('conversation.input.overlay', { sessionId, useInput, inputActions, ...owner })
  });
  return react_dom.createPortal(portal, document.body);
}

export function nativePluginInputOverlaySource(source) {
  for (const binding of [REACT_DOM_BINDING, REACT_JSX_BINDING, 'let react=require("react")']) {
    const count = source.split(binding).length - 1;
    if (count !== 1) {
      throw new Error(`[pack-core] Native input-overlay React binding changed: ${binding}, hits=${count}, expected 1`);
    }
  }
  const bindingSource = [
    'const EMPTY_DSHM_INPUT={sessionId:"",draft:"",draftRev:-1,busy:true};',
    readDshmNativeInput.toString(),
    subscribeDshmNativeInput.toString(),
    dshmFiberFor.toString(),
    dshmBelongsToOverlay.toString(),
    dshmPortalOwnedByOverlay.toString(),
    dshmHideUnownedCardChildren.toString(),
    dshmSafeDomPortalFallback.toString(),
    dshmFixedContainingBlock.toString(),
    dshmSetViewportRect.toString(),
    dshmSetViewportPosition.toString(),
    `const INPUT_OVERLAY_HORIZONTAL_GUTTER=${INPUT_OVERLAY_HORIZONTAL_GUTTER};`,
    `const INPUT_OVERLAY_VERTICAL_GUTTER=${INPUT_OVERLAY_VERTICAL_GUTTER};`,
    `const INPUT_OVERLAY_BOTTOM_GUTTER=${INPUT_OVERLAY_BOTTOM_GUTTER};`
  ].join('\n');
  let out = replaceUnique(source, BINDING_MARK, COMPONENT_ANCHOR,
    `${BINDING_MARK}${bindingSource}\n${COMPONENT_ANCHOR}`, 'binding');
  out = replaceUnique(out, COMPONENT_MARK, COMPONENT_ANCHOR,
    `${COMPONENT_MARK}${DshmNativeInputOverlay.toString()}\n${COMPONENT_ANCHOR}`, 'component');
  out = replaceUnique(out, SLOT_MARK, SLOT_ANCHOR,
    '/* DSHM_NATIVE_INPUT_OVERLAY_SLOT */children:globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_MODE__===`input-overlay`&&sessionId===globalThis.__DSHM_NATIVE_PLUGIN_SURFACE_SESSION_ID__?(0,react_jsx_runtime.jsx)(DshmNativeInputOverlay,{sessionId,useInput,inputActions,renderSlot}):renderSlot(`conversation.input.overlay`,{})',
    'stock slot');
  return out;
}

export function patchNativePluginInputOverlay(stage, log = () => {}) {
  const file = join(stage, nativePluginInputOverlayFile);
  if (!existsSync(file)) throw new Error(`[pack-core] Native plugin input-overlay: missing ${file}`);
  const source = readFileSync(file, 'utf8');
  const patched = nativePluginInputOverlaySource(source);
  if (patched === source) return false;
  writeFileSync(file, patched, 'utf8');
  log('[pack-core] Native plugin input-overlay hook: exact stock owner with native capture and insertion');
  return true;
}

function selfTest() {
  const fixture = 'let react=require("react");let react_dom=require("react-dom");let react_jsx_runtime=require("react/jsx-runtime");'
    + COMPONENT_ANCHOR + 'return null})const x={className:InputBar_module_css_default.overlayAnchor,"data-composer-overlay":true,children:renderSlot(`conversation.input.overlay`,{})};';
  const patched = nativePluginInputOverlaySource(fixture);
  assert.match(patched, /__DSHM_NATIVE_PLUGIN_INPUT_OVERLAY_CLIENT__/);
  assert.match(patched, /api\.captureInputOverlay\(\)/);
  assert.match(patched, /api\.insertInputOverlayText\(span\.__dshmNativeSnapshot, text\) === true/);
  assert.match(patched, /selectionStart/);
  assert.match(patched, /phase: current\.busy \? 'sending' : 'plain'/);
  assert.match(patched, /renderSlot\(`conversation\.input\.overlay`,\{\}\)/);
  assert.match(patched, /react_dom\.createPortal\(portal, document\.body\)/);
  assert.equal((patched.match(/let react_dom=require\("react-dom"\)/g) || []).length, 1);
  assert.match(patched, /'data-composer-card': true/);
  assert.match(patched, /"data-composer-overlay":true/);
  const surfacePath = join(process.cwd(), 'hostcore/plugins/dshm-native-plugin-surface/lib/client.js');
  const surfaceSource = readFileSync(surfacePath, 'utf8');
  assert.ok(surfaceSource.includes('body > #root{visibility:hidden!important;opacity:0!important;pointer-events:none!important}'));
  assert.ok(surfaceSource.includes('content:none!important;display:none!important;visibility:hidden!important;background:none!important'));
  assert.doesNotMatch(patched, /nativeActions\s*=\s*\{\.\.\.inputActions/);
  assert.doesNotMatch(patched, /getRootElement|document\.getSelection/);
  assert.doesNotMatch(patched, /dsh-cl-panel|dsh-ctx-orb-portal/);
  const owner = {};
  const rolelessPluginPortal = { '__reactFiber$fixture': { tag: 5, return: { tag: 0, stateNode: owner, return: null } } };
  const unrelatedPortal = { '__reactFiber$other': { tag: 5, return: { tag: 0, stateNode: {}, return: null } } };
  assert.equal(dshmPortalOwnedByOverlay(rolelessPluginPortal, owner), true);
  assert.equal(dshmPortalOwnedByOverlay(unrelatedPortal, owner), false);
  const decorationStyles = {};
  const decoration = {
    style: { setProperty(name, value, priority) { decorationStyles[name] = [value, priority]; } },
    setAttribute(name, value) { this[name] = value; }
  };
  const ownedChild = { '__reactFiber$owned': { tag: 5, return: { tag: 0, stateNode: owner, return: null } } };
  dshmHideUnownedCardChildren({ children: [ownedChild, decoration] });
  assert.equal(decorationStyles.display[0], 'none');
  assert.equal(decorationStyles.display[1], 'important');
  assert.equal(decoration['aria-hidden'], 'true');
  assert.equal(ownedChild['aria-hidden'], undefined);
  const originalWindow = globalThis.window;
  globalThis.window = { innerWidth: 1200, innerHeight: 800 };
  const fallbackCandidate = (rect, modal = 'false') => ({
    getAttribute: name => name === 'aria-modal' ? modal : null,
    getBoundingClientRect: () => rect
  });
  const fallbackPortal = (candidate, matches = false) => ({
    matches: () => matches,
    querySelector: () => candidate
  });
  const cardRect = { left: 100, top: 500, right: 300, bottom: 700 };
  assert.equal(dshmSafeDomPortalFallback(fallbackPortal(fallbackCandidate({ left: 240, top: 320, right: 600, bottom: 480, width: 360, height: 160 })), cardRect), true);
  assert.equal(dshmSafeDomPortalFallback(fallbackPortal(fallbackCandidate({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }, 'true')), cardRect), false);
  assert.equal(dshmSafeDomPortalFallback(fallbackPortal(fallbackCandidate({ left: 1000, top: 20, right: 1150, bottom: 180, width: 150, height: 160 })), cardRect), false);
  const originalGetComputedStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({
    transform: 'matrix(2, 0, 0, 2, 0, 0)', perspective: 'none', filter: 'none',
    contain: 'none', willChange: 'auto'
  });
  const transformedParent = {
    parentElement: null, offsetWidth: 300, offsetHeight: 200, clientLeft: 0, clientTop: 0,
    scrollLeft: 0, scrollTop: 0,
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 600, height: 400 })
  };
  const positionedRoot = { parentElement: transformedParent, style: {} };
  dshmSetViewportRect(positionedRoot, 300, 250, 400, 200);
  assert.equal(positionedRoot.style.left, '100px');
  assert.equal(positionedRoot.style.top, '100px');
  assert.equal(positionedRoot.style.width, '200px');
  assert.equal(positionedRoot.style.height, '100px');
  if (originalGetComputedStyle === undefined) delete globalThis.getComputedStyle;
  else globalThis.getComputedStyle = originalGetComputedStyle;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  assert.equal(nativePluginInputOverlaySource(patched), patched);
  assert.throws(() => nativePluginInputOverlaySource(fixture.replace(SLOT_ANCHOR, 'children:null')), /stock slot anchor changed/);
}

if (process.argv.includes('--self-test')) selfTest();
