#!/usr/bin/env node
/** Check both the native TabBar host and the action material on phone sheet controls. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = panel => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + panel + '.ets', import.meta.url), 'utf8');
const minimum = {
  BackgroundJobs:2, ChangeReview:1, CompactPreview:2, Feedback:1, HistoryImage:3, OfficePreview:1,
  PdfPreview:1, PlanPreview:1, QuestionCard:1, SchedulePanel:1, SessionActions:1, SessionExport:1,
  Shell:12, TablePreview:1, TerminalPanel:2, TurnOutline:1, TurnPanels:1, Workspace:2
};

function checkHost(source) {
  for (const part of ['if (immersiveMaterialSupported())', 'HdsTabs()', '.tabBar(this.ActionTab())',
    '.vertical(false)', '.barPosition(BarPosition.End)', '.barBackgroundColor(Color.Transparent)',
    '.barBackgroundBlurStyle(BlurStyle.NONE)', '.focusOnTouch(false)']) {
    assert.ok(source.includes(part), part);
  }
  assert.match(source, /else\s*\{\s*this\.content\(\)/, 'missing plain fallback');
}

function checkPanel(name, source) {
  const rows = [...source.matchAll(/^( +)MobileSheetActions\(\{[^\n]+\}\) \{\r?\n([\s\S]*?)^\1\}/gm)];
  assert.ok(rows.length >= minimum[name], name + ' missing footer');
  let total = 0;
  for (const [, ,body] of rows) {
    const buttons = body.split(/\bButton\(/).slice(1);
    for (const button of buttons) {
      assert.match(button, /\.systemMaterial\(actionButtonMaterial\(/, name + ' missing action material');
      assert.match(button, /\.backgroundColor\((?:this\.materialSupported|immersiveMaterialSupported\(\)) \? Color\.Transparent\s*:/,
        name + ' must leave the system material visible');
      assert.doesNotMatch(button, /\.(?:shadow|clickEffect|border)\(/, name + ' competing visual effect');
      total++;
    }
  }
  return total;
}

// Compare the tint composited over white with a white button label. The actual
// device backdrop can vary, so still verify the final rendering on hardware.
function checkLightContrast(theme) {
  const fns = ['accentTint', 'dangerTint'].map(name => {
    const code = theme.match(new RegExp('export function ' + name + '\\([\\s\\S]*?\\n\\}'))?.[0];
    assert.ok(code, name);
    return code.replace('export ', '');
  });
  const colors = runInNewContext(stripTypeScriptTypes(fns.join('\n')) +
    '\n[accentTint(),dangerTint(),accentTint(false),dangerTint(false)]', {isNativeDark:()=>false});
  for (const tint of colors) {
    assert.match(tint,/^#[0-9a-f]{8}$/i);
    const [alpha, ...channels] = tint.slice(1).match(/../g).map(x => parseInt(x,16)/255);
    assert.ok(alpha > 0 && alpha < 1, 'preserve translucency');
    const linear = channels.map(c => {
      const s = 1 - alpha * (1 - c);
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    const contrast = 1.05 / (0.05 + 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]);
    assert.ok(contrast >= 4.5, 'light action contrast: ' + tint);
  }
}
const theme = read('Theme');
checkLightContrast(theme);

const host = read('SheetActions');
checkHost(host);
let count = 0;
for (const name of Object.keys(minimum)) count += checkPanel(name, read(name));
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkLightContrast(theme.replaceAll(/#[0-9A-F]{8}/g,'#B80A59F7')),assert.AssertionError);
  assert.throws(()=>checkHost(host.replace('BarPosition.End','BarPosition.Start')),assert.AssertionError);
  const plan = read('PlanPreview');
  for(const token of ['MobileSheetActions({', 'Color.Transparent : Light.SURFACE_ALT', 'systemMaterial(actionButtonMaterial(']) {
    assert.throws(()=>checkPanel('PlanPreview',plan.replaceAll(token,'')),assert.AssertionError,token);
  }
}
console.log('PASS mobile action bars:', Object.keys(minimum).length,'panels,',count,'direct material buttons');
