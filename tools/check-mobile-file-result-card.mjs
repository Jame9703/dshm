#!/usr/bin/env node
/** Replay production file projection, folding, paging and card actions without a device or clipboard. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8').replaceAll('\r', '');
const mobile = name => read('phone/src/main/ets/mobile/Mobile' + name + '.ets');
const card = mobile('FileResultCard');
const strings = JSON.parse(read('phone/src/main/resources/base/element/mobile_file_result.json')).string;
const labels = new Map(strings.map(row => ['app.string.' + row.name, row.value]));
const source = [read('connection/src/main/ets/protocol/JsonValue.ets'), mobile('FileLink'),
  mobile('SecretDisplay'), mobile('FileResult')].join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');

function compile(view) {
  const controller = view.slice(view.indexOf('const PAGE_ROWS'), view.indexOf('  @Builder'))
    .replace('@Component\nexport struct MobileFileResultCard', 'class MobileFileResultCard')
    .replace(/@(?:Prop|State|Watch)(?:\('[^']+'\))? /g, '');
  const js = stripTypeScriptTypes(source + '\n' + controller + '\n}\n({MobileFileResultCard, mobileFileResult})');
  return runInNewContext(js, { TrajectoryKind: {TOOL:'tool'}, ToolState: {SUCCESS:'success'},
    $r(key, ...args) {
      const label = labels.get(key);
      assert.ok(label, key);
      assert.equal(label.match(/%s/g)?.length ?? 0, args.length, key);
      return label.replace(/%s/g, () => args.shift());
    }
  });
}

function verify(view) {
  assert.match(view, /@Prop @Watch\('reset'\) result: MobileFileResult/);
  assert.match(view, /ForEach\(this\.page\.rows,/);
  assert.match(view, /if \(index === this\.page\.gap\) \{\s*this\.FoldButton\(\)/);
  assert.match(view, /if \(this\.expanded && this\.page\.hidden > 0\)/);
  assert.match(view, /this\.toggleWrap\(\)/);
  assert.match(view, /ScrollDirection\.Horizontal/);
  assert.match(view, /WordBreak\.BREAK_ALL/);
  assert.match(view, /Image\(fileArtwork\(path\)\)/);
  assert.match(view, /Text\(path\.substring\(0, path\.lastIndexOf\('\/'\)\)\)/);
  assert.match(view, /Text\(String\(row\.line\)\)[\s\S]*?this\.page\.digits \* this\.codeSize/);
  assert.equal(view.match(/\.onClick\(this\.rowAction\(row\)\)/g)?.length, 2);
  assert.match(view, /\.onClick\(this\.copyAction\(\)\)/);
  assert.doesNotMatch(view, /toolOutput|toolArgs|fileResultMeta|fetch\(|openLink|readFile|hilog|console\.|#[a-f\d]{6}/i);
  for (const [, key] of view.matchAll(/\$r\('(app\.string\.mobile_result_\w+)'/g)) assert.ok(labels.get(key), key);
  const {MobileFileResultCard, mobileFileResult} = compile(view);
  const project = (name, args, meta, output = '') => mobileFileResult({
    id:'ev-call-a', callId:'a', kind:'tool', toolState:'success', toolName:name, toolArgs:JSON.stringify(args),
    toolOutput:output, fileResultMeta:meta, toolCallTurn:1, toolSuccessTurn:1, cardCall:true, toolSingleText:true
  }, '/work');
  const secret = 'sk-' + '1234567890'.repeat(3);
  const files = ['left/main.ts','right/main.ts'].map((path, group) => ({
    path, matches:Array.from({length:25}, (_,i) => ({lineNumber:group*10000+i+1, line:i===10 ? secret : 'row ' + i}))
  }));
  const grep = project('grep', {pattern:'row'}, {shape:'matches', truncated:true, total:85, files});
  assert.ok(grep, '分组检索夹具必须通过真实投影');
  const copied = [], opened = [];
  const ui = Object.assign(new MobileFileResultCard(), {result:grep, copy:text=>copied.push(text),
    locate:link=>opened.push([link.path,link.line])});
  ui.aboutToAppear();
  assert.equal(ui.summary(), '显示 50 / 85 处匹配 · 2 个文件');
  const rows = () => ui.page.rows;
  assert.equal(rows().length,8);
  assert.equal(ui.page.gap,4);
  assert.equal(ui.page.hidden,44);
  assert.equal(rows()[0].text,'left/main.ts');
  assert.equal(rows()[4].text,'right/main.ts','尾部必须补回不同文件的标题');
  assert.equal(ui.page.digits,5);
  const copyAll=ui.copyAction();
  const stale = ui.rowAction(rows()[1]);
  ui.rowAction(rows()[7])();
  assert.deepEqual(opened,[['right/main.ts',10025]]);
  ui.rowAction(rows()[0])();
  assert.equal(rows()[1].text,'right/main.ts');
  assert.equal(ui.page.hidden,19);
  stale();
  assert.equal(opened.length,1,'旧位置不能误定位到其他行');
  copyAll();
  assert.equal(copied[0],grep.copy);
  assert.ok(copied[0].includes('left/main.ts\n1: row 0') && copied[0].includes('right/main.ts\n10001: row 0'));
  assert.ok(!copied[0].includes(secret),'不复制隐藏敏感值');
  ui.rowAction(rows()[0])();
  ui.toggleFold();
  assert.equal(ui.page.pages,2);
  assert.equal(rows().length,32);
  ui.showPage(99);
  assert.equal(ui.page.index,1);
  assert.equal(rows()[0].text,'right/main.ts');
  assert.equal(rows()[1].line,10006);
  ui.toggleWrap();
  assert.equal(ui.wrapped,true);
  ui.toggleFold();
  assert.equal(ui.page.index,0);
  assert.equal(rows().length,8);
  const oldCopy=ui.copyAction();
  const oldOpen=ui.rowAction(rows()[7]);
  const lines=Array.from({length:80},(_,index)=>({number:101+index,text:'  line '+index}));
  ui.result=project('read',{file_path:'src/a.ts',offset:101,limit:80},
    {path:'/work/src/a.ts',offset:101,totalLines:235,lang:'ts',lines},
    '<path>/work/src/a.ts</path>\n<type>file</type>\n<content>\nexample\n</content>');
  assert.ok(ui.result,'读取夹具必须通过真实投影');
  ui.reset();
  assert.equal(ui.wrapped,false);
  assert.equal(ui.summary(),'显示 80 / 235 行');
  assert.deepEqual(Array.from(rows(),row=>row.line),[101,102,103,104,177,178,179,180]);
  oldCopy(); oldOpen();
  assert.equal(copied.length,1);
  assert.equal(opened.length,1);
  ui.rowAction(rows()[4])();
  assert.deepEqual(opened.at(-1),['src/a.ts',177]);
  ui.copyAction()();
  assert.equal(copied.at(-1),lines.map(row=>row.text).join('\n'),'复制窗口全文，不混入行号或省略标记');
  const paths=Array.from({length:1500},(_,i)=>'dir'+i+'/index.ts');
  const glob = list=>project('glob',{pattern:'**/*.ts'},{shape:'paths',paths:list,truncated:false,total:list.length});
  ui.result=glob(paths);
  ui.reset();
  assert.equal(ui.summary(),'1500 个路径');
  ui.toggleFold();
  const seen=[];
  for(let i=0;i<ui.page.pages;i++){
    ui.showPage(i);
    assert.ok(rows().length<=32);
    seen.push(...rows().map(row=>row.text));
  }
  assert.deepEqual(seen,paths);
  ui.rowAction(rows().at(-1))();
  assert.deepEqual(opened.at(-1),[paths.at(-1),0]);
  ui.result=glob([]);
  ui.reset();
  ui.copyAction()();
  assert.equal(copied.length,2,'空结果不改剪贴板');
  ui.result=grep;
  ui.reset();
  const onClick=ui.rowAction(rows()[1]);
  ui.aboutToDisappear();
  onClick(); ui.copyAction()();
  assert.equal(opened.length,3);
  assert.equal(copied.length,2);
}

verify(card);
if(process.argv.includes('--self-test')){
  const mutations=[
    ['PAGE_ROWS: number = 32','PAGE_ROWS: number = 2000'],
    ['page.rows.unshift(owner);',''],
    ['page.gap = visible.gapIndex;',''],
    ['revision !== this.revision','false'],
    ['this.copy(this.result.copy);',"this.copy('');"],
    ['this.result.copy.length > 0','true'],
    ['this.locate(row.target);',''],
    ['this.wrapped = !this.wrapped;',''],
    ['.onClick(this.rowAction(row))',''],
    ['Image(fileArtwork(path))', 'Image(path)']
  ];
  for(const [from,to] of mutations){
    const mutant=card.replace(from,to);
    assert.notEqual(mutant,card,from);
    assert.throws(()=>verify(mutant),assert.AssertionError,from);
  }
  console.log('自测检出 '+mutations.length+' 项变异');
}
console.log('PASS 手机文件结果卡：分组、首尾折叠、分页、行号定位、换行、脱敏复制与复用');
