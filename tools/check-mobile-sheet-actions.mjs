#!/usr/bin/env node
/** Check both the native TabBar host and the action material on phone sheet controls. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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

const host = read('SheetActions');
checkHost(host);
let count = 0;
for (const name of Object.keys(minimum)) count += checkPanel(name, read(name));
if (process.argv.includes('--self-test')) {
  assert.throws(()=>checkHost(host.replace('BarPosition.End','BarPosition.Start')),assert.AssertionError);
  const plan = read('PlanPreview');
  for(const token of ['MobileSheetActions({', 'Color.Transparent : Light.SURFACE_ALT', 'systemMaterial(actionButtonMaterial(']) {
    assert.throws(()=>checkPanel('PlanPreview',plan.replaceAll(token,'')),assert.AssertionError,token);
  }
}
console.log('PASS mobile action bars:', Object.keys(minimum).length,'panels,',count,'direct material buttons');
