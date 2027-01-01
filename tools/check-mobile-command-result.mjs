#!/usr/bin/env node
/** 在隔离 VM 回放工具回执。不打开终端、不执行指令、不访问剪贴板或设备。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const mobile = name => read('phone/src/main/ets/mobile/'+name+'.ets');
const source = mobile('MobileCommandResult');
const json = read('connection/src/main/ets/protocol/JsonValue.ets');
const mask = mobile('MobileSecretDisplay');

function compile(raw) {
  const code = [json,mask,mobile('MobileAnsi'),raw,'({mobileCommandResult,maskedDisplay})'].join('\n')
    .replace(/^import .*;$/gm,'').replaceAll('export ','');
  return runInNewContext(stripTypeScriptTypes(code),{
    ToolState:{SUCCESS:'success'},TrajectoryKind:{TOOL:'tool'}
  });
}
const shell = {command:'printf Copper1121',description:'测试输出'};
const duplicate = 'Copper1121\n[stderr]\nCopper1121\n[exit code: 7]';
const make = (toolName='bash',args=shell,toolOutput=duplicate)=>({
  id:'ev-call-result',callId:'result',kind:'tool',toolName,toolArgs:JSON.stringify(args),toolOutput,
  cardCall:true,toolSingleText:true,toolCallTurn:1,toolSuccessTurn:1,toolState:'success'
});

function verify(raw) {
  assert.doesNotMatch(raw,/@kit\.|fileIo|sendPrompt|copyMobileText|startTerminal|openExternal|console\./);
  const {mobileCommandResult:result,maskedDisplay}=compile(raw);
  const job_id='bash-0ab1345689abcabc';
  const job=(text,options={})=>result(make('job_output',{job_id,...options},text));
  const single=job('Pebble1627\n[stderr]\nPebble1627\n[status: completed, exit code: 0]');
  assert.ok(single);
  assert.equal(single.output,'Pebble1627');
  assert.equal(single.jobDetail,'exit code: 0');
  assert.equal(single.jobState,'completed');
  assert.equal(single.repeated,true);
  assert.equal(job('out\n[stderr]\nerr\n[status: failed]').output,'out\n[stderr]\nerr');
  assert.equal(job('(no new output)\n[status: running]').output,'');
  const partial=job('partial\n[output truncated]\n[status: failed, exit code: 1]');
  assert.equal(partial.failed,true);
  assert.equal(partial.truncated,true);
  assert.equal(partial.output,'partial');
  const dropped=job('part\n[some output was dropped from memory; full output: /tmp/spill]\n[status: killed]');
  assert.equal(dropped.output,'part');
  assert.equal(dropped.truncated,true);
  assert.equal(job('data\n[status: invalid]'),undefined);
  assert.equal(job('data\n[status: completed]',{job_id:'  '}),undefined);
  const list=text=>result(make('job_list',{},text));
  assert.equal(list('(no background jobs)').jobs.length,0);
  const jobs=list('a [bash] completed — echo hi\nb [pwsh] running — test').jobs;
  assert.equal(jobs.length,2);
  assert.equal(jobs[0].label,'echo hi');
  assert.equal(jobs[1].status,'running');
  assert.equal(list('a [bash] fake — echo'),undefined);
  assert.equal(list(Array(65).fill('a [bash] running — echo').join('\n')),undefined);
  const kill=text=>result(make('job_kill',{job_id,reason:'cleanup'},text));
  assert.equal(kill('requested cancellation of job '+job_id).jobs[0].status,'requested');
  assert.equal(kill('job '+job_id+' had already finished [status: completed]').jobs[0].status,'finished');
  assert.equal(kill('job '+job_id+' had already finished [status: running]'),undefined);
  assert.equal(kill('requested cancellation of job another'),undefined);
  const token='sk-'+'x2'.repeat(14);
  assert.ok(!JSON.stringify(job(token+'\n[status: failed, '+token+']')).includes(token));
  assert.ok(!JSON.stringify(list('a [bash] completed — '+token)).includes(token));
  const sample=make();
  const before=JSON.stringify(sample);
  const card=result(sample);
  assert.ok(card);
  assert.equal(card.command,shell.command);
  assert.equal(card.output,'Copper1121\n','退出码之后仍只保留一份重复输出，保留行末换行');
  assert.equal(card.repeated,true);
  assert.equal(card.exit,'7');
  assert.equal(card.failed,true);
  assert.equal(card.range,'');
  assert.equal(card.truncated,false);
  assert.equal(JSON.stringify(sample),before,'原始回执仍可查看');
  const multi=result(make('pwsh',{command:'Write-Output 1,2',description:'多行'},'1\n2\n[stderr]\n1\n2\n'));
  assert.equal(multi.repeated,true);
  assert.equal(multi.output,'1\n2\n');
  assert.equal(multi.exit,'0');
  assert.equal(multi.failed,false);
  for (const [marker,exit,failed] of [['','0',false],['[exit code: 7]','7',true],
    ['[exit code: null]','null',true],['[killed by signal: SIGTERM]','SIGTERM',true]]) {
    const output='正常\n[stderr]\n另一个通道\n';
    const value=result(make('bash',shell,output+marker));
    assert.equal(value.repeated,false);
    assert.equal(value.output,output);
    assert.equal(value.exit,exit);
    assert.equal(value.failed,failed);
  }
  const cwd='/work/临时目录';
  const noDescription=make('bash',{command:'pwd'},cwd+'\n');
  assert.equal(result(noDescription),undefined,'持久 shell 无单次退出状态');
  const inDir=result({...noDescription,terminalCwd:cwd});
  assert.equal(inDir.cwd,cwd);
  assert.equal(inDir.command,'pwd');
  assert.equal(inDir.exit,'0');
  for (const patch of [
    {id:'ev-call-other'},{callId:'missing'},{kind:'message'},{toolName:'unknown'},
    {cardCall:false},{toolSingleText:false},{toolSingleText:undefined},{toolState:'failed'},
    {toolState:'running'},{toolDiffStatus:'nested'},{toolCallTurn:0,toolSuccessTurn:0},
    {streaming:true},{toolCallTurn:-1,toolSuccessTurn:-1},{toolCallTurn:1.5,toolSuccessTurn:1.5},
    {toolOutput:'x'.repeat(262145)},{toolArgs:JSON.stringify({...shell,command:'x'.repeat(32769)})},
    {toolCallTurn:2},{toolSuccessTurn:undefined},{toolArgs:'{broken'}
  ]) assert.equal(result({...make(),...patch}),undefined,JSON.stringify(patch));
  for (const args of [{...shell,command:''},{...shell,command:' \t'},{...shell,description:''},
    {...shell,timeoutMs:0},{...shell,workdir:7},{...shell,run_in_background:true},{...shell,run_in_background:'false'}]) {
    assert.equal(result(make('bash',args)),undefined,JSON.stringify(args));
  }
  for (const suffix of [
    '\n[still running after 3000ms; moved to background job job-1]',
    '\n\n(Omitted 123 bytes. Full formatted result stored at: /qa/spill.txt. Read the retained file.)'
  ]) assert.equal(result(make('bash',shell,'preview'+suffix)),undefined,suffix);
  const sendArgs={sessionId:'qa',text:'echo FIRST',submit:true};
  const sent=result(make('terminal_send',sendArgs,'FIRST\n[wait: quiet]\n[session: running]'));
  assert.equal(sent.command,'echo FIRST');
  assert.equal(sent.exit,'');
  assert.equal(sent.failed,false);
  assert.equal(sent.output,'FIRST\n[wait: quiet]\n[session: running]');
  const sendOutput=(viewport,waitReason='stdin_read',exit='',truncated=false)=>{
    const status = exit ? 'exited code='+exit+' signal=null' : 'running';
    const raw=(viewport||'(no new output)')+'\n[wait: '+waitReason+']\n[session: '+status+']'+
      (truncated?'\n[output truncated]':'');
    const input=make('terminal_send',sendArgs,raw);
    input.terminalSend={raw,outputLength:viewport.length,waitReason,exit,truncated};
    return input;
  };
  const literalFooter = 'actual\n[wait: stdin_read]\n[session: running]';
  const linked=sendOutput(literalFooter);
  assert.equal(result(linked).output,literalFooter);
  assert.equal(result(linked).terminalWait,'stdin_read');
  assert.equal(result({...linked,terminalSend:undefined}).output,linked.toolOutput);
  assert.equal(result({...linked,toolOutput:'other'}).output,'other');
  const changed='unrelated '+linked.toolOutput;
  assert.equal(result({...linked,toolOutput:changed}).output,changed);
  assert.equal(result(sendOutput('')).output,'');
  assert.equal(result(sendOutput('(no new output)')).output,'(no new output)');
  assert.equal(result(sendOutput('value','timeout')).failed,false);
  const clipped=result(sendOutput('\x1b[32mOK\x1b[0m','inferred_idle','',true));
  assert.equal(clipped.truncated,true);
  assert.equal(clipped.output,'OK');
  assert.equal(clipped.runs?.[0]?.color,32);
  assert.equal(result(sendOutput('error','session_exit','4')).failed,true);
  assert.equal(result(sendOutput('ok','session_exit','0')).failed,false);
  for(const outputLength of [-1,0.1,linked.toolOutput.length+1]) {
    assert.equal(result({...linked,terminalSend:{...linked.terminalSend,outputLength}}).output,linked.toolOutput);
  }
  const userMarker='COMMAND\n[exit code: 7]';
  const literal=result(make('terminal_send',sendArgs,userMarker));
  assert.equal(literal.output,userMarker,'持久终端的输出不应被当作退出标志');
  assert.equal(literal.exit,'');
  const readArgs={sessionId:'qa',offset:0,count:2};
  const retained=result(make('terminal_read',readArgs,'FIRST\nSECOND\n[lines: 1-2 of 2]'));
  assert.equal(retained.exit,'');
  assert.equal(retained.failed,false);
  assert.equal(retained.output,'FIRST\nSECOND');
  assert.equal(retained.range,'1–2 / 2');
  assert.equal(retained.truncated,false);
  const limited=result(make('terminal_read',readArgs,userMarker+'\n[lines: 0-2 of 2]\n[output truncated]'));
  assert.equal(limited.range,'0–2 / 2');
  assert.equal(limited.output,userMarker);
  assert.equal(limited.truncated,true);
  assert.equal(limited.exit,'');
  const empty=result(make('terminal_read',{sessionId:'qa'},'(no retained output)\n[lines: 0-0 of 0]'));
  assert.equal(empty.output,'(no retained output)');
  assert.equal(empty.range,'0–0 / 0');
  const beyond=result(make('terminal_read',{...readArgs,offset:7},'(no retained output)\n[lines: 7-7 of 2]'));
  assert.equal(beyond?.range,'7–7 / 2','越过保留页尾的空页仍有合法范围');
  for(const patch of [{offset:-1},{count:0},{count:0.3},{offset:0.7},{count:'1'},{offset:null}]) {
    assert.equal(result(make('terminal_read',{...readArgs,...patch},'text\n[lines: 0-2 of 3]')),undefined);
  }
  for(const output of ['missing','text\n[lines: 7-1 of 9]','text\n[lines: 0-9 of 2]',
    'text\n[lines: 0-1 of 2]\ntrailing text','text\n[lines: 1-2 of 9007199254740992]',
    'text\n[lines: 9007199254740992-9007199254740992 of 1]']) {
    assert.equal(result(make('terminal_read',readArgs,output)),undefined);
  }
  for (const args of [{...sendArgs,sessionId:''},{...sendArgs,submit:1},
    {...sendArgs,text:42},{...sendArgs,run_in_background:true}]) {
    assert.equal(result(make('terminal_send',args,'reply')),undefined);
  }
  assert.equal(result(make('terminal_read',{},'raw\n[lines: 1-1 of 1]')),undefined);
  const terminalId='3f2a8b64-1c2d-4e5f-9a6b-7c8d9e0f1a2b';
  const userRead=(args,text)=>result(make('user_terminal_read',args,text));
  const screen=userRead({id:terminalId,lines:2},'\x1b[31mCERISE\x1b[0m\n[lines: 0-1 of 3]');
  assert.ok(screen);
  assert.equal(screen.command,'');
  assert.equal(screen.exit,'');
  assert.equal(screen.failed,false);
  assert.equal(screen.repeated,false);
  assert.equal(screen.range,'0–1 / 3');
  assert.equal(screen.truncated,false);
  assert.equal(screen.output,'CERISE');
  assert.deepEqual(Array.from(screen.runs??[],r=>[r.text,r.color]),[['CERISE',31]]);
  assert.ok(!JSON.stringify(screen).includes(terminalId),'不能显示终端 uuid');
  assert.ok(userRead({id:terminalId},'only\n[lines: 0-1 of 1]'),'lines 缺省合法');
  assert.equal(userRead({id:terminalId,lines:1},'one\n[lines: 0-1 of 1]').range,'0–1 / 1');
  const screenCut=userRead({id:terminalId,lines:500},'newest\n[lines: 0-1 of 9]\n[output truncated]');
  assert.equal(screenCut.output,'newest');
  assert.equal(screenCut.range,'0–1 / 9');
  assert.equal(screenCut.truncated,true);
  const screenEmpty=userRead({id:terminalId},'(empty screen)\n[lines: 0-0 of 0]');
  assert.equal(screenEmpty.output,'(empty screen)');
  assert.equal(screenEmpty.range,'0–0 / 0');
  assert.equal(screenEmpty.truncated,false);
  const screenSecret='sk-'+'B2'.repeat(14);
  const maskedScreen=userRead({id:terminalId},screenSecret.slice(0,2)+'\x1b[31m'+screenSecret.slice(2)+'\x1b[0m\n[lines: 0-1 of 1]');
  assert.equal(maskedScreen.output,maskedDisplay(screenSecret));
  assert.ok(!JSON.stringify(maskedScreen).includes(screenSecret));
  assert.ok(!JSON.stringify(maskedScreen).includes(terminalId));
  assert.ok(!maskedScreen.runs?.length);
  for (const id of ['','not-a-uuid',terminalId.toUpperCase(),' '+terminalId,terminalId+'\n',
    terminalId.slice(1),terminalId.slice(0,-1),'0ab13456-89ab-3abc-8abc-0ab1345689ab',
    '0ab13456-89ab-4abc-cabc-0ab1345689ab',42,null]) {
    assert.equal(userRead({id},'x\n[lines: 0-1 of 1]'),undefined,JSON.stringify(id));
  }
  assert.equal(userRead({},'x\n[lines: 0-1 of 1]'),undefined);
  for (const lines of [0,-1,1.5,'2',null,true,9007199254740992]) {
    assert.equal(userRead({id:terminalId,lines},'x\n[lines: 0-1 of 1]'),undefined,String(lines));
  }
  for (const output of ['missing','text\n[lines: 1-2 of 2]','text\n[lines: 0-3 of 2]',
    'text\n[lines: 0-1 of 9007199254740992]','text\n[lines: 0-9007199254740992 of 2]',
    'text\n[lines: 0-1 of 2]\ntrailing text','text\n[lines: 0-1 of 2]\n[output truncated] ',
    'text\n[lines: -1-2 of 2]','text\n[lines: 0-1 of 2] ']) {
    assert.equal(userRead({id:terminalId},output),undefined,output);
  }
  assert.equal(userRead({id:terminalId,lines:1,run_in_background:true},'x\n[lines: 0-1 of 1]'),undefined);
  const userItem=make('user_terminal_read',{id:terminalId,lines:1},'x\n[lines: 0-1 of 1]');
  assert.equal(result({...userItem,toolState:'failed'}),undefined,'失败回执不展示');
  assert.equal(result({...userItem,toolSuccessTurn:2}),undefined,'跨轮回执不展示');
  assert.equal(result({...userItem,cardCall:false}),undefined,'非单轮卡片不展示');
  const intact='A\n[exit code: 7]\nB\n';
  assert.equal(result(make('bash',shell,intact)).output,intact,'仅提取末行退出标记');
  const color=result(make('bash',shell,'\x1b[31m红色\x1b[0m\n'));
  assert.equal(color.output,'红色\n');
  const escape=result(make('pwsh',shell,'A\x1b]0;title\x07B\x1b]8;;https://invalid.example\x1b\\C\x1b]8;;\x1b\\\r\n'));
  assert.equal(escape.output,'ABC\n');
  const distinct='AB\n[stderr]\nAC\n';
  assert.equal(result(make('bash',shell,distinct)).output,distinct);
  assert.equal(result(make('bash',shell,distinct)).repeated,false);
  const secret='sk-'+'A1'.repeat(14);
  const masked=result(make('bash',{...shell,command:'echo '+secret},secret+'\n'));
  assert.equal(masked.output,maskedDisplay(secret+'\n'));
  assert.equal(masked.command,maskedDisplay('echo '+secret));
  assert.ok(!JSON.stringify(masked).includes(secret));
  const embedded=secret.slice(0,2)+'\x1b[31m'+secret.slice(2)+'\x1b[0m';
  const safe=result({...make('bash',shell,embedded),terminalCwd:cwd+'/'+secret});
  assert.equal(safe.output,maskedDisplay(secret));
  assert.ok(!JSON.stringify(safe).includes(secret));
  assert.ok(!safe.runs?.length);
  assert.ok(!card.runs?.length);
  const line = '\x1b[1;31mRuby\x1b[0m \x1b[32mJade\x1b[0m Stone\n';
  const colored = result(make('bash',shell,line+'[stderr]\n'+line));
  assert.equal(colored.output,'Ruby Jade Stone\n');
  assert.deepEqual(Array.from(colored.runs ?? [], r => [r.text,r.color,r.bold]),
    [['Ruby',31,true],[' ',0,false],['Jade',32,false],[' Stone\n',0,false]]);
  const rgb = result(make('bash',shell,'\x1b[38;5;208mMango\x1b[38;2;30;190;215mSky\x1b[39mIce'));
  assert.deepEqual(Array.from(rgb.runs, r => [r.text,r.color]), [
    ['Mango',0x1ff8700],['Sky',0x11ebed7],['Ice',0]
  ]);
  const background = result(make('bash',shell,'\x1b[31;48;2;0;1;32mred\x1b[0m'));
  assert.deepEqual(Array.from(background.runs, r => [r.color,r.bold]), [[31,false]]);
  for (const invalid of ['38;5;256','38;2;1;2','38;5;','38;1;31','38;2;0;0;999']) {
    const bad = result(make('bash',shell,'\x1b[1;'+invalid+'mDanger'));
    assert.equal(bad.output,'Danger');
    assert.equal(bad.runs,undefined);
  }
  const many = result(make('bash',shell,'\x1b[31ma\x1b[32mb'.repeat(1000)));
  assert.equal(many.output,'ab'.repeat(1000));
  assert.ok(!many.runs?.length);
}

const ansi = mobile('MobileAnsi').replace(/^import .*;$/gm,'').replaceAll('export ','');
const theme = mobile('MobileTheme');
const lightStart = theme.indexOf('export class Light {');
const lightEnd = theme.indexOf('\n}\n\n/** 面板动作按钮', lightStart);
assert.ok(lightStart >= 0 && lightEnd > lightStart);
const lightClass = theme.slice(lightStart, lightEnd + 2).replace('export ','');
const colorOf = dark => {
  const prefix = 'let nativeDarkValue='+dark+';\n'+lightClass+'\n';
  return runInNewContext(stripTypeScriptTypes(prefix+ansi+'\n({runColor,colorCache})'),
    {isNativeDark:()=>dark});
};
const srgb = channel => { const v=channel/255; return v<=0.04045?v/12.92:Math.pow((v+0.055)/1.055,2.4); };
const luminanceOf = hex => {
  const n=parseInt(hex.slice(1),16);
  return 0.2126*srgb(n>>16&255)+0.7152*srgb(n>>8&255)+0.0722*srgb(n&255);
};
const contrastOf = (fg,bg) => {
  const a=luminanceOf(fg), b=luminanceOf(bg);
  return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
};
const cube = n => n===0?0:55+n*40;
const rgbCode = (r,g,b) => 0x1000000+r*65536+g*256+b;
for (const dark of [false,true]) {
  const {runColor,colorCache} = colorOf(dark);
  const themeOf = runInNewContext(stripTypeScriptTypes('let nativeDarkValue='+dark+';\n'+lightClass+'\nLight'));
  const bg = themeOf.SURFACE_ALT;
  assert.equal(bg, dark?'#1D1F26':'#F3F5F9');
  assert.equal(runColor(dark?0x1ffffff:0x1000000),dark?'#ffffff':'#000000');
  assert.equal(runColor(dark?0x1000000:0x1ffffff),dark?'#8c8c8c':'#6e6e6e');
  const check = (code,label) => {
    const ratio = contrastOf(runColor(code), bg);
    assert.ok(ratio >= 4.5, label+' '+code.toString(16)+' '+runColor(code)+' '+ratio.toFixed(3));
  };
  for (const code of [0,39,...Array.from({length:8},(_,i)=>30+i),...Array.from({length:8},(_,i)=>90+i)]) {
    check(code,'ANSI16');
  }
  for (let n=0;n<256;n++) {
    const code = n<8?30+n:n<16?90+n-8:n<232?rgbCode(cube(Math.floor((n-16)/36)),cube(Math.floor((n-16)/6)%6),cube((n-16)%6)):rgbCode(8+10*(n-232),8+10*(n-232),8+10*(n-232));
    check(code,'PALETTE'+n);
  }
  for (let v=0;v<256;v+=5) { check(rgbCode(v,v,v),'GRAY'); }
  for (let r=0;r<256;r+=17) for (let g=0;g<256;g+=17) for (let b=0;b<256;b+=17) {
    check(rgbCode(r,g,b),'TRUE');
  }
  let seed=0x12345678;
  for (let i=0;i<3000;i++) {
    seed=(seed*1664525+1013904223)>>>0;
    const r=seed>>>16&255;
    seed=(seed*1664525+1013904223)>>>0;
    const g=seed>>>16&255;
    seed=(seed*1664525+1013904223)>>>0;
    const b=seed>>>16&255;
    check(rgbCode(r,g,b),'RANDOM');
  }
  assert.ok(colorCache.size <= 2048, '有界缓存');
}
const view = mobile('MobileCommandCard');
{
  const methods = ['reset','output','status','detail','failedState','waitLabel','failureDetail'].map(key =>
    view.match(new RegExp('^  private '+key+'\\([\\s\\S]*?^  \}', 'm'))[0]);
  const Card = runInNewContext(stripTypeScriptTypes('class Card {\n'+methods.join('\n')+'\n}\nCard'),{
    $r:(key, value)=>key+' '+value
  });
  const ui = new Card();
  ui.terminalTitle='终端 2';
  ui.result={range:'0–3 / 3',output:'$ echo VALUE\nVALUE\n$ '};
  ui.reset();
  assert.equal(ui.status(),'终端 2');
  assert.equal(ui.detail(),'app.string.mobile_run_lines 3');
  assert.equal(ui.longLine,false);
  ui.result={range:'0–2 / 5',output:'W'.repeat(90)};
  ui.reset();
  assert.equal(ui.longLine,true);
  assert.equal(ui.detail(),'0–2 / 5');
  ui.result.truncated=true;
  assert.equal(ui.detail(),'app.string.mobile_run_clipped 0–2 / 5');
  for(const [terminalWait,suffix] of [['stdin_read','stdin'],['timeout','timeout'],['inferred_idle','idle'],['session_exit','exit']]){
    ui.result={terminalWait,exit:'',failed:false};
    assert.equal(ui.status(),'app.string.mobile_terminal_wait_'+suffix+' undefined');
    assert.equal(ui.detail(),'');
  }
  ui.result={terminalWait:'session_exit',exit:'7',failed:true};
  assert.equal(ui.detail(),'app.string.mobile_run_code 7');
  assert.ok(view.includes("if (this.result.truncated)"));
  assert.ok(view.includes("mobile_run_truncated"));
}
const sliceCode = view.slice(view.indexOf('function runWindow('), view.indexOf('/** 不把'));
const windowOf = runInNewContext(stripTypeScriptTypes(sliceCode + '\nrunWindow'));
const styled = compile(source).mobileCommandResult(make('bash',shell,
  '\x1b[31m中文🌍\n' + 'line\n'.repeat(14) + '\x1b[32m末行\n'));
const text = styled.output.slice(0,-1);
const tail = text.split('\n').slice(-4).join('\n');
const head = text.split('\n').slice(0,4).join('\n');
for (const [start, expected] of [[0,head],[text.length-tail.length,tail],[0,text]]) {
  const sliced = windowOf(styled.runs, start, expected.length);
  assert.equal(sliced.map(r=>r.text).join(''),expected);
  assert.equal(sliced[0].color,31);
  assert.equal(sliced.at(-1).color,expected===head?31:32);
}
assert.match(view,/this\.copy\(this\.result\.output\)/);
assert.match(view,/this\.Lines\(this\.tail, this\.output\(\)\.length - this\.tail\.length\)/);
verify(source);
if(process.argv.includes('--self-test')) {
  for (const [from,to] of [
    ['send.raw === output', 'true'],
    ['output.slice(0, send.outputLength)', 'output'],
    ['truncated = send.truncated;', 'truncated = false;'],
    ["name === 'job_output' ||", 'false ||'],
    ["requested ? 'requested' : 'finished'", "'finished'"],
    ["if (dropped >= 0)", "if (false)"],
    ["result.output = visibleOutput(output)", "result.output = output"],
    ['item.cardCall !== true','false'],
    ['item.toolSingleText !== true','false'],
    ['item.toolSuccessTurn !== item.toolCallTurn','false'],
    ["item.toolDiffStatus === 'nested'",'false'],
    ["item.id !== 'ev-call-' + item.callId",'false'],
    ['item.toolState !== ToolState.SUCCESS','false'],
    ['item.streaming ||','false ||'],
    ['item.toolOutput.length > 262144','false'],
    ['!foreground(args)','false'],
    ['output.includes(\' Full formatted result stored at: \')','false'],
    ['repeated = true;', 'repeated = false;'],
    ['status.index + 1','status.index'],
    ['output.slice(0, pos) === output.slice(pos + marker.length)','true'],
    ['truncated = !!tail[4];','truncated = false;'],
    ['Number(tail[1]) !== Number(tail[2])','true'],
    ['!Number.isSafeInteger(Number(tail[3]))','false'],
    ['output = output.slice(0, tail.index);',''],
    ['output: clean','output: output'],
    ['runs: commandRuns(output, clean)', 'runs: undefined'],
    ['command: visibleOutput(command)','command: command'],
    ["if (!USER_TERMINAL_ID.test(getString(args, 'id') ?? '')) { return undefined; }",''],
    ['if (lines === undefined || !Number.isSafeInteger(lines) || lines < 1) { return undefined; }',''],
    ['Number(tail[1]) !== 0','false'],
    ['Number(tail[2]) > Number(tail[3])) { return undefined; }','false) { return undefined; }'],
    ['output = output.slice(0, tail.index);',''],
    ['truncated = !!tail[4];','truncated = false;']
  ]) {
    const mutant=source.replaceAll(from,to);
    assert.notEqual(mutant,source,from);
    assert.throws(()=>verify(mutant),assert.AssertionError,from);
  }
}
console.log('PASS 手机命令回执：同轮配对、退出状态、重复输出、控制符、脱敏和原始回退');
