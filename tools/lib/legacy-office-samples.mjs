// Synthetic Word 97 and PowerPoint binary samples. No real documents or user files.
export function file(first, second) {
  const bytes = Buffer.alloc(19 * 512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(bytes);
  for (const [p,v] of [[26,3],[28,65534],[30,9],[32,6]]) bytes.writeUInt16LE(v,p);
  for (const [p,v] of [[44,1],[48,1],[56,4096],[60,-2],[68,-2]]) bytes.writeInt32LE(v,p);
  bytes.fill(255,80,1024);
  for (let i=0;i<18;i++) bytes.writeInt32LE(i===0 ? -3 : i%8===1 ? -2 : i+1,512+i*4);
  for (const [i,name] of ['Root Entry',first,second].entries()) {
    const p=1024+128*i;
    bytes.write(name,p,'utf16le');
    bytes.writeUInt16LE(name.length*2+2,p+64);
    bytes[p+66]=i ? 2 : 5;
    bytes.fill(255,p+68,p+80);
    if (i<2) bytes.writeUInt32LE(i+1,p+(i===0 ? 76 : 72));
    if (i) {
      bytes.writeUInt32LE(i===1 ? 2 : 10,p+116);
      bytes.writeUInt32LE(4096,p+120);
    }
  }
  return [bytes,bytes.subarray(1536,5632),bytes.subarray(5632)];
}
export function doc(raw = '正文\r\x13CODE\x14结果\x15\r') {
  const [bytes,w,t]=file('WordDocument','1Table');
  for (const [p,v] of [[0,0xa5ec],[2,0xc1],[10,512],[32,14],[62,22],[152,93]]) w.writeUInt16LE(v,p);
  w.writeUInt32LE(raw.length,76);
  w.writeUInt32LE(21,422);
  w.write(raw+'私有页脚',1024,'utf16le');
  t[0]=2;
  t.writeUInt32LE(16,1);
  t.writeUInt32LE(raw.length+4,9);
  t.writeUInt32LE(1024,15);
  return bytes;
}
export const u32 = n => { const b=Buffer.alloc(4); b.writeUInt32LE(n); return b; };
export function record(type, body, flags=0) {
  return Buffer.concat([u32(type*65536+flags),u32(body.length),body]);
}
export function deck(outline) {
  const [bytes,user,ppt]=file('Current User','PowerPoint Document');
  record(4086,Buffer.concat([u32(20),u32(0xe391c05f),u32(2800),Buffer.alloc(8)])).copy(user);
  const text = s => Buffer.concat([record(3999,u32(4)),record(4000,Buffer.from(s,'utf16le'))]);
  const ref = n => record(1011,Buffer.concat([u32(n),u32(0),u32(outline ? 1 : 0),u32(257+n),u32(0)]));
  const ids = Buffer.concat([ref(3),...(outline ? [text('大纲')] : []),ref(2)]);
  record(1000,record(4080,ids,15),15).copy(ppt);
  for (const i of [1,2]) {
    const box = outline && i===2 ? record(3998,u32(0)) : text(i===1 ? '隐藏' : '内嵌');
    const drawing=record(1036,record(0xf004,record(0xf00d,box,15),15),15);
    const show = Buffer.alloc(16);
    if (i===1) show[10]=4;
    record(1006,Buffer.concat([drawing,record(1017,show)]),15).copy(ppt,512*i);
  }
  record(6002,Buffer.concat([u32(3*1048576+1),u32(0),u32(512),u32(1024)])).copy(ppt,2400);
  const edit=Buffer.alloc(28);
  edit[7]=3;
  edit.writeUInt32LE(2400,12);
  edit.writeUInt32LE(1,16);
  record(4085,edit).copy(ppt,2800);
  return bytes;
}
export const u16 = n => { const b=Buffer.alloc(2); b.writeUInt16LE(n); return b; };
export const shapeText = s => Buffer.concat([record(3999,u32(4)),record(4000,Buffer.from(s,'utf16le'))]);
export const outlineRef = n => record(3998,u32(n));
export const hiddenProps = () => record(0xf00b,Buffer.concat([u16(0x03bf),u32(0x00020002)]),16);
export const clientBox = (...inner) => record(0xf00d,Buffer.concat(inner),15);
export const sp = (children, hidden=false) => record(0xf004, hidden ? Buffer.concat([hiddenProps(),...children]) : Buffer.concat(children),15);
export const spgr = (...children) => record(0xf003,Buffer.concat(children),15);
// Synthetic decks that isolate outline-index extraction for hidden shapes, hidden groups and nested groups.
export function shapeDeck(specs) {
  const [bytes,user,ppt]=file('Current User','PowerPoint Document');
  record(4086,Buffer.concat([u32(20),u32(0xe391c05f),u32(2800),Buffer.alloc(8)])).copy(user);
  const ids=[];
  specs.forEach((spec,i)=> {
    ids.push(record(1011,Buffer.concat([u32(i+2),u32(0),u32(spec.outline ? 1 : 0),u32(259+i),u32(0)])));
    if (spec.outline) ids.push(shapeText(spec.outline));
  });
  record(1000,record(4080,Buffer.concat(ids),15),15).copy(ppt);
  const offsets=[0];
  specs.forEach((spec,i)=> {
    const body=[record(1036,Buffer.concat(spec.shapes),15)];
    if (spec.hidden) { const show=Buffer.alloc(16); show[10]=4; body.push(record(1017,show)); }
    record(1006,Buffer.concat(body),15).copy(ppt,512*(i+1));
    offsets.push(512*(i+1));
  });
  record(6002,Buffer.concat([u32(offsets.length*1048576+1),...offsets.map(o=>u32(o))])).copy(ppt,2400);
  const edit=Buffer.alloc(28);
  edit[7]=3;
  edit.writeUInt32LE(2400,12);
  edit.writeUInt32LE(1,16);
  record(4085,edit).copy(ppt,2800);
  return bytes;
}
