#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../phone/src/main/ets/mobile/' + file + '.ets', import.meta.url), 'utf8');
const display = read('MobileSecretDisplay');
const component = read('MobileMaskedMessage');
const shell = read('MobileShell');
function verify(src, widget, page) {
  assert.match(page, /if \(needsMask\(entry\.body\)\) \{\s*MobileMaskedMessage\(\{[\s\S]*?text: entry\.body,[\s\S]*?else if \(entry\.sessionLabels/);
  assert.ok(page.includes('copyMobileText(this.getUIContext(), entry.body)'));
  assert.ok(widget.includes("ImageSpan(this.shown === part.start ? $r('app.media.mobile_secret_hide') : $r('app.media.mobile_secret_reveal'))"));
  assert.match(widget, /accessibilityText\(maskedDisplay\(this.text\)\)/);
  assert.match(widget, /@Prop @Watch\('onContentChanged'\) text/);
  assert.match(widget, /@StorageProp\(KEY_APP_FOREGROUND_ACTIVE\) @Watch\('onForegroundChanged'\)/);
  assert.match(widget, /if \(!visible \|\| ratio <= 0\) \{ this\.hide\(\); \}/);
  assert.match(widget, /this\.shown === part\.start \? this\.text\.substring/);
  assert.doesNotMatch(src + widget, /console\.|hilog|pasteboard|preferences|fetch\(|AppStorage\.set/);
  const refs = read('MobileReferenceText').split('@Component')[0];
  const comp = widget.slice(widget.indexOf('interface MaskedRun'),widget.indexOf('  build()'))
    .replace('@Component','').replace('export struct MobileMaskedMessage','class MobileMaskedMessage')
    .replace(/@(?:Prop|State|Watch\([^)]*\)|StorageProp\([^)]*\))\s*/g,'') + '}';
  const code = stripTypeScriptTypes((src + '\n' + refs + '\n' + comp).replaceAll('export ', ''));
  const timers = new Map();
  let serial = 0;
  const api = runInNewContext(code + '\n;({maskedDisplay,needsMask,displayPieces,MobileMaskedMessage})', {
    setTimeout(fn, ms) { assert.equal(ms, 10000); timers.set(++serial, fn); return serial; },
    clearTimeout(id) { timers.delete(id); }
  });
  const plain = 'not a password\nhttps://example.invalid/normal\n@Title 中文 🙂';
  assert.equal(api.maskedDisplay(plain), plain);
  assert.equal(api.needsMask(plain), false);
  const input = 'a https://user:FAKE@example.invalid/ b\nhttps://demo:NOTREAL@test.invalid/ @Title';
  assert.equal(api.maskedDisplay(input), 'a https://user:****@example.invalid/ b\nhttps://demo:*******@test.invalid/ @Title');
  const dummy = 'sk-' + 'dummy'.repeat(6) + '4';
  assert.equal(api.maskedDisplay(dummy), dummy.slice(0,8) + '*'.repeat(dummy.length-8));
  assert.equal(api.maskedDisplay('sk-'+'word'.repeat(10)), 'sk-'+'word'.repeat(10));
  for (const prefix of ['ta','di','A','_', '1']) {
    const label=prefix+dummy;
    assert.equal(api.needsMask(label),false);
    assert.equal(api.maskedDisplay(label),label);
  }
  const token = 'ghp_' + 'Demo'.repeat(9);
  assert.equal(api.maskedDisplay('ok'+token), 'ok'+token.slice(0,8)+'*'.repeat(token.length-8));
  const tagged='任务：'+dummy;
  assert.equal(api.maskedDisplay(tagged),'任务：'+dummy.slice(0,8)+'*'.repeat(dummy.length-8));
  const embedded='https://'+dummy+':DEMO@example.invalid';
  assert.equal(api.maskedDisplay(embedded),'https://'+'*'.repeat(dummy.length+5)+'@example.invalid');
  const mixed='ta'+dummy+' '+dummy;
  assert.equal(api.displayPieces(mixed).filter(p=>p.hidden).length,1);
  assert.equal(api.displayPieces(mixed).find(p=>p.hidden).start, dummy.length+3);
  const block = '-----BEGIN PRIVATE KEY-----\nDEMO\n-----END PRIVATE KEY-----';
  assert.equal(api.maskedDisplay(block).split('\n')[1], '****');
  assert.equal(api.maskedDisplay(block).length, block.length);
  const ui = new api.MobileMaskedMessage();
  ui.text = input;
  ui.labels = ['Title'];
  const runs = ui.runs();
  assert.equal(runs.filter(r => r.reference).length, 1);
  const hidden = runs.filter(r=>r.start>=0);
  assert.equal(hidden.length,2);
  assert.equal(ui.shown,-1);
  assert.ok(!JSON.stringify(runs).includes('NOTREAL'));
  ui.toggle(hidden[0].start);
  assert.equal(ui.shown,hidden[0].start);
  ui.toggle(hidden[1].start);
  assert.equal(timers.size,1);
  assert.equal(ui.shown,hidden[1].start);
  ui.toggle(hidden[1].start);
  assert.equal(ui.shown,-1);
  ui.toggle(3);
  timers.values().next().value();
  assert.equal(ui.shown,-1);
  for(const event of ['onContentChanged','aboutToDisappear','onForegroundChanged']){
    ui.toggle(3);
    if(event==='onForegroundChanged') ui.foreground=false;
    ui[event]();
    assert.equal(ui.shown,-1);
    assert.equal(timers.size,0);
  }
  ui.toggle(3);
  assert.equal(ui.shown,-1);
}
verify(display, component, shell);
if (process.argv.includes('--self-test')) {
  for(const [which,find,replace] of [
    [0,'\\bsk-', 'sk-'],
    [0,"keep = 0;",'keep = 3;'],[0,'if (!needsMask(text))', 'if (true)'],
    [1,'10000','50000'],[1,'if (!this.foreground)','if (false)'],
    [1,'this.shown = -1;', 'this.shown = 0;'],
    [1,'maskedDisplay(this.text)','this.text'],[1,'this.hide();\n    this.revision++;','this.revision++;'],
    [2,'if (needsMask(entry.body))','if (false)']
  ]) {
    const files = [display,component,shell];
    assert.ok(files[which].includes(find),find);
    files[which] = files[which].replace(find,replace);
    assert.throws(()=>verify(...files),assert.AssertionError,find);
  }
}
console.log('PASS 已发送消息遮盖、引用组合、可见性、前后台、逐项显示与自动隐藏');
