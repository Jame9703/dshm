#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../phone/src/main/ets/mobile/MobileWallpaper.ets', import.meta.url), 'utf8');

async function verify(code) {
  assert.match(code, /strength: this\.blurValue/);
  assert.match(code, /backdropBlur\(this\.kind === 'off' \? 0 : this\.glass /);
  const methods = code.split('export struct MobileWallpaperPanel {')[1].split('@Builder')[0].replace(/@(Prop|State) /g, '');
  const removed = [], applied = [];
  const Panel = runInNewContext(stripTypeScriptTypes('class Panel {' + methods + '}\nPanel'), {
    getContext: () => ({}), MobileWallpaperStore: class {}, $r: x => x
  });
  const panel = new Panel();
  panel.initial = { kind: 'warm', path: '', blur: 55, glass: 70 };
  panel.applyChoice = c => applied.push({ ...c });
  panel.getUIContext = () => ({ getPromptAction: () => ({ showToast() {} }) });
  panel.store.discard = async (_, path) => removed.push(path);
  panel.store.pick = async (_, file) => file ? 'local' : '';
  panel.aboutToAppear();
  await panel.choose('file');
  await panel.choose('photo');
  assert.equal(panel.pickedFrom, 'file');
  assert.equal(panel.path, 'local');
  panel.blurValue = 0;
  panel.glass = 100;
  assert.equal(panel.initial.blur, 55);
  panel.store.save = async () => false;
  await panel.save();
  assert.deepEqual(applied, []);
  assert.deepEqual(removed, []);
  panel.store.save = async () => true;
  await panel.save();
  panel.aboutToDisappear();
  assert.deepEqual(applied, [{ kind: 'photo', path: 'local', blur: 0, glass: 100 }]);
  assert.deepEqual(removed, []);

  const draft = new Panel();
  draft.initial = panel.initial;
  draft.store = panel.store;
  draft.aboutToAppear();
  await draft.choose('file');
  draft.store.pick = async () => 'late';
  const pending = draft.choose('photo');
  draft.aboutToDisappear();
  await pending;
  assert.deepEqual(removed, ['local', 'late']);
  assert.equal(draft.path, 'local');
}

await verify(src);
if (process.argv.includes('--self-test')) {
  for (const [from, to] of [
    ['strength: this.blurValue', 'strength: this.glass'],
    ['if (success)', 'if (true)'],
    ['this.pickedFrom = kind', "this.pickedFrom = 'photo'"],
    ['await this.store.discard(context, path)', 'void 0']
  ]) {
    await assert.rejects(verify(src.replace(from, to)), { name: 'AssertionError' });
  }
}
console.log('Mobile wallpaper panel checks passed');
