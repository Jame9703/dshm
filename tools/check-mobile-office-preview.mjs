#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
const read = name => readFileSync(new URL('../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url), 'utf8');
const logic = read('OfficeText');
const panel = read('OfficePreview');
const shell = read('Shell');
const workspace = read('Workspace');
const node = (_name, _attributes = {}, ..._elements) => ({_name,_attributes,_elements});
const span = text => node('w:r',{},node('w:t',{}, {_text:text}));
const p = text => node('w:p',{},span(text));
const cells = (...cols) => node('w:tr',{},...cols.map(col => node('w:tc',{},p(col))));
const word = node('w:document',{},node('w:body',{},
  node('w:p',{}, node('w:pPr',{},node('w:pStyle',{'w:val':'1'})),span('Header')),
  node('w:p',{},span('Hello'),node('w:hyperlink',{},span(' world')),
    node('w:del',{},span('deleted')),node('w:r',{},node('w:rPr',{},node('w:vanish')),node('w:t',{}, {_text:'hidden'}))),
  node('w:sdt',{},node('w:sdtContent',{},p('new'))),
  node('w:tbl',{},cells('a','','c'),cells('x','y','z'))));
const styles = node('w:styles',{},node('w:style',{'w:styleId':'1'},node('w:name',{'w:val':'heading 1'})));
const slide = (label, show='1') => node('p:sld',{show},node('p:cSld',{},node('p:spTree',{},
  node('p:sp',{},node('p:nvSpPr',{},node('p:nvPr',{},node('p:ph',{type:'title'}))),
    node('p:txBody',{},p(label))),
  node('p:grpSp',{},node('p:sp',{},node('p:txBody',{},p('group')))),
  node('p:graphicFrame',{},node('a:graphic',{},node('a:graphicData',{},node('a:tbl',{},cells('a','b'))))))));
const rel = id => node('Relationship',{Id:id,Target:'slides/'+id+'.xml',Type:'internal/slide'});
const presentation = node('p:presentation',{},node('p:sldIdLst',{},
  ...['three','two','one'].map(id => node('p:sldId',{id:'123','r:id':id}))));
const files = {
  'word/document.xml':word, 'word/styles.xml':styles, 'ppt/presentation.xml':presentation,
  'ppt/_rels/presentation.xml.rels':node('Relationships',{},rel('one'),rel('two'),rel('three')),
  'ppt/slides/one.xml':slide('first'), 'ppt/slides/two.xml':slide('hidden','0'), 'ppt/slides/three.xml':slide('third')
};
async function verify(code) {
  const helpers = read('OfficeArchive').split('export function localName')[1];
  const joined = read('WorkbookFormat')+'\n'+read('HtmlImage')+'\nfunction localName'+helpers+'\n'+code;
  const ts = joined.replace(/^import .*$/gm,'').replaceAll('export ','');
  let parts = structuredClone(files);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const reads = [];
  const {officeBlocks, selectedOfficeText, officeOcrItems, officeOcrDraft} = runInNewContext(stripTypeScriptTypes(ts)+'\n({officeBlocks,selectedOfficeText,officeOcrItems,officeOcrDraft})',{
    OfficeArchive: class {
      async picture(key) { reads.push(key); return parts[key]; }
      has(key) { return Object.hasOwn(parts,key); }
      async part(key) { assert.ok(Object.hasOwn(parts,key)); return parts[key]; }
    },
    util:{ Base64Helper:class { encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); } }},
    taskpool:{Task:{isCanceled:()=>false}},
    getArray:(v,k)=>v?.[k],getString:(v,k)=>v?.[k],getRecord:(v,k)=>v?.[k]
  });
  const blocks = structuredClone(await officeBlocks(null,false));
  assert.equal(blocks[0].kind,'heading');
  assert.deepEqual(blocks[3].columns,['a','','c']);
  assert.equal(blocks[1].text,'Hello world');
  assert.equal(selectedOfficeText(blocks,[4,1,3]), 'Hello world\n\na\t\tc\nx\ty\tz');
  assert.equal(selectedOfficeText(blocks,[2]),'new');
  assert.equal(selectedOfficeText(blocks,[100]),'');
  assert.equal(selectedOfficeText([{text:'a'.repeat(32001),title:''}],[0]),'');
  const deck = structuredClone(await officeBlocks(null,true));
  assert.deepEqual(deck.map(x=>x.number),[1,3]);
  assert.equal(selectedOfficeText(deck,[1,0]),'third\ngroup\na\tb\n\nfirst\ngroup\na\tb');
  const picture = node('p:pic',{},node('p:blipFill',{},node('a:blip',{'r:embed':'rPic'})));
  const relations = Target => node('Relationships',{},node('Relationship',{Id:'rPic',Target,Type:'internal/image'}));
  parts['word/media/test.png'] = png;
  const drawing = node('w:drawing',{},node('a:blip',{embed:'rPic'}));
  const body = parts['word/document.xml']._elements[0]._elements;
  body.push(node('w:p',{},node('w:r',{},drawing)), p('after'),
    node('w:p',{},node('w:r',{},node('w:rPr',{},node('w:vanish')),drawing)));
  const rels = 'word/_rels/document.xml.rels';
  parts[rels] = relations('media/test.png');
  const illustrated = await officeBlocks(null,false);
  assert.equal(illustrated.length,7);
  assert.equal(illustrated[5].pictures?.[0]?.source,'data:image/png;base64,'+png.toString('base64'));
  assert.equal(illustrated[5].pictures?.[0]?.ratio,1);
  assert.equal(illustrated[6].text,'after');
  assert.deepEqual(reads,['word/media/test.png']);
  await officeBlocks(null,false,false);
  assert.equal(reads.length,1,'extracting draft text skips images');
  for (const patch of [{TargetMode:'External'},{Target:'media/../test.png'},{Target:'https://example.invalid/media/test.png'},
    {Target:'/ppt/media/test.png'},{Type:'internal/hyperlink'}]) {
    parts[rels] = relations('media/test.png');
    Object.assign(parts[rels]._elements[0]._attributes,patch);
    assert.equal((await officeBlocks(null,false))[5].pictures,undefined);
  }
  assert.equal(reads.length,1);
  parts[rels] = relations('media/test.png');
  parts[rels]._elements[0]._attributes.TargetMode = 'External';
  const linked = (await officeBlocks(null,false))[5];
  assert.equal(linked.pictures,undefined);
  assert.ok(linked.notices?.includes('picture-external'),'external links are flagged');
  assert.equal(reads.length,1,'external images are never read');
  for (const [file,code] of [['pic.emf','picture-vector'],['pic.wmf','picture-vector'],['pic.svg','picture-vector'],
    ['pic.gif','picture-format'],['pic.webp','picture-format']]) {
    parts['word/media/'+file] = Buffer.from('not-an-image');
    parts[rels] = relations('media/'+file);
    const blocked = structuredClone((await officeBlocks(null,false))[5]);
    assert.equal(blocked.pictures,undefined,file);
    assert.ok(blocked.notices?.includes(code),file+' should report '+code);
    assert.equal(reads.length,1,'unsupported '+file+' is not read');
  }
  parts[rels] = relations('/word/media/test.png');
  parts['word/media/test.png'] = png.subarray(0,20);
  const broken = await officeBlocks(null,false);
  assert.equal(broken[5].pictures,undefined);
  assert.ok(broken[5].notices?.includes('picture-size'),'broken or oversized images report degradation');
  assert.equal(broken[6].text,'after');
  parts['ppt/slides/three.xml']._elements[0]._elements[0]._elements.push(picture);
  parts['ppt/slides/_rels/three.xml.rels'] = relations('../media/test.png');
  parts['ppt/media/test.png'] = png;
  const illustratedDeck = await officeBlocks(null,true);
  assert.equal(illustratedDeck[0].pictures?.[0]?.ratio,1);
  assert.equal(illustratedDeck[1].pictures,undefined);
  assert.equal(reads.at(-1),'ppt/media/test.png');
  parts['ppt/slides/_rels/three.xml.rels'] = relations('/ppt/media/photo.jpeg');
  parts['ppt/media/photo.jpeg'] = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==','base64');
  assert.equal((await officeBlocks(null,true))[0].pictures?.[0]?.source,
    'data:image/jpeg;base64,'+parts['ppt/media/photo.jpeg'].toString('base64'));
  const oversize = Buffer.from(png);
  oversize.writeUInt32BE(8192,16);
  parts['word/media/test.png'] = oversize;
  const oversized = (await officeBlocks(null,false))[5];
  assert.equal(oversized.pictures,undefined);
  assert.ok(oversized.notices?.includes('picture-size'),'oversized images report degradation');
  parts['word/media/test.png'] = png;
  for (let i=0;i<90;i++) body.push(node('w:p',{},node('w:r',{},drawing)));
  const repeated = await officeBlocks(null,false);
  assert.equal(repeated.filter(block=>block.pictures).length,64);
  assert.ok(repeated.some(block=>block.notices?.includes('picture-limit')),'picture reference cap is visible');
  assert.equal(reads.filter(path=>path==='word/media/test.png').length,4,'reuse repeated embeds');
  parts = structuredClone(files);
  const point = (idx, value) => node('c:pt',{idx:String(idx)},node('c:v',{}, {_text:value}));
  const tx = name => node('c:tx',{},node('c:v',{}, {_text:name}));
  const series = node('c:ser',{},tx('East'),
    node('c:cat',{},node('c:strRef',{},node('c:strCache',{},point(0,'June'),point(2,'August')))),
    node('c:val',{},node('c:numLit',{},point(2,'30'),point(0,'-10'),point(1,'#N/A'))));
  const chart = node('c:chartSpace',{},node('c:chart',{},node('c:title',{},tx('Orders')),
    node('c:plotArea',{},node('c:barChart',{},series))));
  const frame = node('p:graphicFrame',{},node('a:graphic',{},node('a:graphicData',{},node('c:chart',{'r:id':'sales'}))));
  parts['ppt/slides/three.xml']._elements[0]._elements[0]._elements.push(frame);
  const links = target => node('Relationships',{},node('Relationship',{Id:'sales',Target:target,Type:'internal/chart'}));
  parts['ppt/slides/_rels/three.xml.rels'] = links('../charts/chart1.xml');
  parts['ppt/charts/chart1.xml'] = chart;
  const charts = structuredClone(await officeBlocks(null,true,false));
  assert.equal(charts[1].kind,'chart');
  assert.equal(charts[1].number,1);
  assert.deepEqual(charts[1].columns,['East · June    -10','East · August    30']);
  assert.deepEqual(charts[1].bars.map(b=>[b.start,b.width]),[[0,25],[25,75]]);
  assert.equal(selectedOfficeText(charts,[1]),'Orders\nEast · June    -10\nEast · August    30');
  parts['word/document.xml']._elements[0]._elements.push(node('w:p',{},node('w:r',{},
    node('w:drawing',{},node('c:chart',{id:'sales'})))));
  parts[rels] = links('/word/charts/chart1.xml');
  parts['word/charts/chart1.xml'] = chart;
  assert.equal((await officeBlocks(null,false)).at(-1).title,'Orders');
  const cached = node('c:numCache',{},node('c:formatCode',{}, {_text:'0.0%'}),
    point(0,'-0.125'),point(1,'0'),point(2,'0.375'));
  series._elements[2] = node('c:val',{},node('c:numRef',{},cached));
  const rates = structuredClone((await officeBlocks(null,false)).at(-1));
  assert.deepEqual(rates.columns,['East · June    -12.5%','East · 2    0.0%','East · August    37.5%']);
  assert.deepEqual(rates.bars.map(b=>[b.start,b.width]),[[0,25],[25,0],[25,75]]);
  parts[rels]._elements[0]._attributes.TargetMode = 'External';
  assert.equal((await officeBlocks(null,false)).at(-1).bars,undefined);
  parts['ppt/slides/_rels/three.xml.rels'] = links('../../charts/chart1.xml');
  assert.equal((await officeBlocks(null,true)).length,2);
  for (const patch of [{TargetMode:'External'}, {Target:'../outside.xml'}, {Target:'https://example.invalid'}]) {
    parts=structuredClone(files);
    Object.assign(parts['ppt/_rels/presentation.xml.rels']._elements[0]._attributes,patch);
    assert.equal(await officeBlocks(null,true),'failed');
  }
  assert.equal(reads.filter(path=>path==='word/media/test.png').length,4);
  parts = structuredClone(files);
  parts['ppt/slides/three.xml']._elements[0]._elements[0]._elements.push(frame);
  const near = (a,b) => Math.abs(a-b) < 1e-6;
  const ser2 = (name, pairs) => node('c:ser',{},tx(name),
    node('c:cat',{},node('c:strRef',{},node('c:strCache',{},...pairs.map(([idx,cat])=>point(idx,String(cat)))))),
    node('c:val',{},node('c:numLit',{},...pairs.map(([idx,v])=>point(idx,String(v))))));
  // 用显式点避免把空类别误当作 0；A: Q1=10,Q2=10；B: Q1=20,Q2=50。
  const stackedSer = (name, values) => node('c:ser',
    {},
    tx(name),
    node('c:cat', {}, node('c:strRef', {}, node('c:strCache', {}, point(0,'Q1'), point(1,'Q2')))),
    node('c:val', {}, node('c:numLit', {}, ...values))
  );
  const stackedChart = node('c:chartSpace',
    {},
    node('c:chart',
      {},
      node('c:plotArea',
        {},
        node('c:barChart',
          {},
          node('c:grouping', {val:'stacked'}),
          stackedSer('A', [point(0,'10'), point(1,'10'), node('c:pt',{idx:'2'}, node('c:v', {}, {_text:''}))]),
          stackedSer('B', [point(0,'20'), point(1,'50'), point(3,'#N/A')])
        )
      )
    )
  );
  parts['ppt/charts/chart1.xml'] = stackedChart;
  parts['ppt/slides/_rels/three.xml.rels'] = links('../charts/chart1.xml');
  const stackedBlocks = await officeBlocks(null,true);
  const stacked = structuredClone(stackedBlocks.find(block=>block.kind==='chart'));
  assert.equal(stacked.columns.length,4,'missing points are omitted, not zero bars');
  assert.ok(!stacked.columns.some(row=>/\s0$/.test(row)),'missing not displayed as zero');
  assert.ok(near(stacked.bars[0].start,0) && near(stacked.bars[0].width,10/60*100));
  assert.ok(near(stacked.bars[1].start,0) && near(stacked.bars[1].width,10/60*100));
  assert.ok(near(stacked.bars[2].start,10/60*100) && near(stacked.bars[2].width,20/60*100));
  assert.ok(near(stacked.bars[3].start,10/60*100) && near(stacked.bars[3].width,50/60*100));
  const percentChart = structuredClone(stackedChart);
  percentChart._elements[0]._elements[0]._elements[0]._elements[0]._attributes.val = 'percentStacked';
  parts['ppt/charts/chart1.xml'] = percentChart;
  const percent = structuredClone((await officeBlocks(null,true)).find(block=>block.kind==='chart'));
  assert.ok(near(percent.bars[0].start,0) && near(percent.bars[0].width,10/30*100));
  assert.ok(near(percent.bars[1].start,0) && near(percent.bars[1].width,10/60*100));
  assert.ok(near(percent.bars[2].start,10/30*100) && near(percent.bars[2].width,20/30*100));
  assert.ok(near(percent.bars[3].start,10/60*100) && near(percent.bars[3].width,50/60*100));
  const comboChart = node('c:chartSpace',
    {},
    node('c:chart',
      {},
      node('c:plotArea',
        {},
        node('c:barChart', {}, ser2('A', [[0,10],[1,20]])),
        node('c:lineChart', {}, ser2('B', [[0,30],[1,40]]))
      )
    )
  );
  parts['ppt/charts/chart1.xml'] = comboChart;
  const combo = structuredClone((await officeBlocks(null,true)).find(block=>block.kind==='chart'));
  assert.equal(combo.columns.length,4);
  assert.equal(combo.bars[2].series,1,'combo series keeps separate colour sequence');
  assert.ok(near(combo.bars[2].start,0) && near(combo.bars[2].width,30/40*100));
  parts = structuredClone(files);
  const orderedBody = parts['word/document.xml']._elements[0]._elements;
  orderedBody.push(node('w:p',{},span('before'),node('w:r',{},node('w:drawing',{},node('a:blip',{embed:'rPic'}))),span('after')));
  parts['word/media/test.png'] = png;
  parts['word/_rels/document.xml.rels'] = node('Relationships',{},
    node('Relationship',{Id:'rPic',Target:'media/test.png',Type:'internal/image'}),
    node('Relationship',{Id:'rH',Target:'header1.xml',Type:'internal/header',TargetMode:'Internal'}));
  parts['word/footnotes.xml'] = node('w:footnotes',{},
    node('w:footnote',{type:'separator'},p('separator note')),
    node('w:footnote',{type:'normal'},p('footnote one')));
  parts['word/comments.xml'] = node('w:comments',{},node('w:comment',{},p('comment one')));
  parts['word/header1.xml'] = node('w:hdr',{},p('header one'));
  const ordered = await officeBlocks(null,false);
  assert.equal(ordered.length,11);
  assert.equal(ordered[5].text,'before');
  assert.ok(ordered[6].pictures && ordered[6].text==='','picture stays between surrounding runs');
  assert.equal(ordered[7].text,'after');
  assert.equal(ordered[8].kind,'footnote');
  assert.equal(ordered[8].text,'footnote one');
  assert.equal(ordered[9].kind,'comment');
  assert.equal(ordered[9].text,'comment one');
  assert.equal(ordered[10].kind,'header');
  assert.equal(ordered[10].text,'header one');
  const ocrBlocks = [
    {kind:'paragraph',title:'',text:'标题\n重复'},
    {kind:'paragraph',title:'',text:'第二段',pictures:[{source:'a',ratio:1}]},
    {kind:'paragraph',title:'',text:'',pictures:[{source:'b',ratio:1},{source:'c',ratio:1}]}
  ];
  assert.equal(JSON.stringify(officeOcrItems(ocrBlocks,[]).map(x=>[x.block,x.source])),JSON.stringify([[1,'a'],[2,'b'],[2,'c']]));
  assert.equal(JSON.stringify(officeOcrItems(ocrBlocks,[2]).map(x=>x.source)),JSON.stringify(['b','c']));
  assert.equal(officeOcrItems(ocrBlocks,[0]).length,0);
  assert.equal(officeOcrDraft(ocrBlocks,[],['图片一\n重复','图片二\n图片一','']), '标题\n重复\n\n第二段\n图片一\n\n图片二');
  assert.equal(officeOcrDraft(ocrBlocks,[2],[null,'图片二\n图片一']), '图片二\n图片一');
  assert.equal(officeOcrDraft(ocrBlocks,[1],['补充',null]), '第二段\n补充');
  assert.equal(officeOcrDraft(ocrBlocks,[0],['未选中的图片文字']), '标题\n重复');
  assert.equal(officeOcrDraft([{kind:'row',title:'',text:'A'},{kind:'row',title:'',text:'',pictures:[{source:'x',ratio:1}]}],[],['B']), 'A\nB');
  assert.equal(officeOcrDraft([{kind:'paragraph',title:'',text:'x'.repeat(32001),pictures:[{source:'x',ratio:1}]}],[],['y']), '');
}
async function verifyExtraction(view) {
  const text = logic.slice(logic.indexOf('export function blockText('));
  const body = view.slice(view.indexOf('function allOfficeText('), view.indexOf('@Concurrent\nfunction officeSearchLines'));
  const ts = (text + '\n' + body).replaceAll('export ', '');
  let blocks = [{title:'',text:'A'}, {title:'',text:''}, {title:'B',text:'C'}];
  const calls = [];
  const extract = runInNewContext(stripTypeScriptTypes(ts)+'\ndraftOfficeText', {
    Uint8Array, loadOffice: () => {}, taskpool: {
      Task: class {
        constructor(_fn, bytes, slides, legacy) {
          calls.push([slides,legacy]);
          structuredClone(bytes, {transfer:[bytes.buffer]});
        }
      },
      execute: async () => blocks
    }
  });
  const original = Uint8Array.of(1,2,3);
  for (const ext of ['doc','PPT','DoCx','pptx']) {
    assert.equal(await extract(original,'sample.'+ext),'A\n\nB\nC');
    assert.equal(original.length,3);
  }
  assert.deepEqual(calls,[[false,true],[true,true],[false,false],[true,false]]);
  assert.equal(await extract(original,'sample.doc.exe'),'');
  assert.equal(await extract(new Uint8Array(16777217),'large.doc'),'');
  assert.equal(calls.length,4);
  for (blocks of [[], 'failed', 'limit', [{text:'x'.repeat(32001)}]]) {
    assert.equal(await extract(original,'a.doc'),'');
  }
}
function verifyIllustration(reader, page) {
  const methods = (src, names) => names.map(name => {
    const start = src.indexOf('  private ' + name + '(');
    assert.ok(start >= 0, name);
    return src.slice(start, src.indexOf('\n  }',start)+4);
  }).join('\n');
  const test = runInNewContext(stripTypeScriptTypes('new class {\n'+
    methods(reader,['openIllustration','showingIllustration','picturePageChanged'])+'\n'+
    methods(page,['officePictureNavigator'])+'\n}'));
  const file = {path:'one.docx'};
  Object.assign(test,{live:true,page:file,snap:{filePreview:file},hub:{snapshot:()=>({filePreview:file})},
    sheet:'files',featureSheetVisible:true,fileOpenTicket:3,office:()=>true, panelPage:'',picturePage:'',
    sheetDismissing:false,pendingSheetVisible:false,appForegroundActive:true,
    composerHost:'host-a',composerSession:'sess-a',connectGeneration:1,activeHostId:'host-a',
    filesOwner:'owner',filesGeneration:1,
    draftWriter:()=>text=>!!text,messageSessionCurrent:()=>true});
  const navigate = test.officePictureNavigator(false);
  test.onPicturePage = navigate;
  test.openIllustration(file.path,'https://example.invalid/sample.png');
  assert.equal(test.panelPage,'');
  const src='data:image/png;base64,AA==';
  test.openIllustration('other.docx',src);
  assert.equal(test.panelPage,'');
  test.openIllustration(file.path,src);
  assert.equal(test.panelPage,'officePicture');
  test.picturePage=test.panelPage;
  assert.ok(test.showingIllustration());
  navigate('officeOcr');
  assert.equal(test.panelPage,'officeOcr');
  test.fileOpenTicket++;
  navigate('officePicture');
  assert.equal(test.panelPage,'officeOcr','stale viewer must not navigate');
  test.picturePage='';
  test.picturePageChanged();
  assert.equal(test.illustration,'');
  assert.equal(test.insertIllustrationText,undefined);
  test.sentDocument={current:()=>true};
  test.sheet='sentDocument';
  test.panelPage='';
  const sent = test.officePictureNavigator(true);
  sent('officePicture');
  assert.equal(test.panelPage,'officePicture');
  const staleDoc = {current:()=>true};
  test.sentDocument=staleDoc;
  sent('officeOcr');
  assert.equal(test.panelPage,'officePicture');
  const liveDoc = {current:()=>true};
  test.sentDocument=liveDoc;
  const liveNav = test.officePictureNavigator(true);
  liveNav('officeOcr');
  assert.equal(test.panelPage,'officeOcr');
  liveDoc.current=()=>false;
  liveNav('');
  assert.equal(test.panelPage,'officeOcr','removed attachment must not navigate');
  liveDoc.current=()=>true;
  test.composerSession='sess-b';
  liveNav('');
  assert.equal(test.panelPage,'officeOcr','session switch must not navigate');
  test.composerSession='sess-a';
  liveNav('');
  assert.equal(test.panelPage,'');
}
verifyIllustration(workspace,shell);

function wiring(view) {
  const part = workspace.split('MobileOfficePreview({')[1].split('MobilePdfPreview({')[0];
  assert.ok(part.includes('this.draftWriter(path)') && part.includes('this.readDocument(path)'));
  assert.ok(shell.includes('xlsx?|docx?|pptx?'));
  assert.ok(part.includes('legacy: /\\.(doc|ppt)$/i.test(this.page.name)'));
  assert.ok(part.includes('slides: /\\.pptx?$/i.test(this.page.name)'));
  assert.ok(view.includes('new taskpool.Task(loadOffice, data, this.slides, this.legacy)'));
  for (const token of ['return await officeBlocks','taskpool.cancel','this.alive','LazyForEach(this.source',
    'maskedDisplay(block.text)','ForEach(block.columns','maskedDisplay(value)','this.insert(text)','actionButtonMaterial(accentTint())']) assert.ok(view.includes(token));
  assert.ok(view.includes('Image(picture.source)') && view.includes('!block.title && !block.pictures'));
  assert.ok(view.includes('this.onPicture?.(picture.source)') && part.includes('this.openIllustration(path, source)'));
  for (const token of ['OcrService.recognizeDataUrl', 'includePicturesText', 'officeOcrItems(',
    'officeOcrDraft(', 'this.cancelOcr()', 'mobile_office_ocr_progress', 'mobile_office_include_pictures',
    'this.ocrTicket++', 'this.alive && ticket === this.ocrTicket && !this.ocrCancel']) {
    assert.ok(view.includes(token), 'missing office OCR integration: ' + token);
  }
  assert.match(view, /Button\(\$r\('app\.string\.mobile_office_include_pictures'\)\)/);
  assert.match(view, /if \(this\.ocrBusy\) \{ this\.OcrProgress\(\) \}/);
  for (const token of ['noticeText(', 'block.notices', 'mobile_office_notice_external',
    'mobile_office_notice_vector', 'mobile_office_notice_size', 'mobile_office_legacy_images']) {
    assert.ok(view.includes(token), 'missing office degradation notice: ' + token);
  }
  assert.ok(workspace.includes("this.picturePage !== 'officeOcr'") && workspace.includes('this.insertIllustrationText?.(text)'));
  assert.doesNotMatch(view,/sendDraft|openLink|console\.|hilog/);
}
wiring(panel);
await verifyExtraction(panel);
await verify(logic);
if (process.argv.includes('--self-test')) {
  await assert.rejects(verifyExtraction(panel.replace('new Uint8Array(data)', 'data')),assert.AssertionError);
  assert.throws(()=>wiring(panel.replace('this.insert(text)','')));
  assert.throws(()=>verifyIllustration(workspace,shell.replace('ticket !== this.fileOpenTicket ||\n        this.snap.filePreview !== file','false ||\n        this.snap.filePreview !== file')),assert.AssertionError);
  for (const [a,b] of [["mode && mode !== 'Internal'",'false'],["output.attach(slide.ids, path);",''],["attribute(rel, 'TargetMode') === 'External'",'false'], ['keys.sort((a: number, b: number): number => a - b)', 'keys.sort((a: number, b: number): number => b - a)'],['selected.slice().sort((a: number, b: number): number => a - b)', 'selected.slice()'],
    ["['0','false'].includes(attribute(source, 'show'))",'false']]) {
    await assert.rejects(verify(logic.replace(a,b)),assert.AssertionError);
  }
}
console.log('PASS Office preview, Word structure, slide order, relationship scope and draft selection');
