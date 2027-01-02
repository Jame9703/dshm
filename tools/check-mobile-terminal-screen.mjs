#!/usr/bin/env node
// Mobile terminal screen model regression: compile MobileAnsi.ets and the
// MobileTerminalOutput class from MobileTerminalClient.ets with Node's built-in
// stripTypeScriptTypes, then run them in vm with maskedDisplay mocked as identity.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const MOBILE = 'phone/src/main/ets/mobile/';
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const ESC = String.fromCharCode(27);
const LF = String.fromCharCode(10);
const CR = String.fromCharCode(13);
const BS = String.fromCharCode(8);
const BEL = String.fromCharCode(7);
const EMOJI = String.fromCharCode(0xD83D, 0xDE00);

function extract(clientRaw = read(MOBILE + 'MobileTerminalClient.ets')) {
  const ansiRaw = read(MOBILE + 'MobileAnsi.ets');
  assert.match(clientRaw, /class MobileTerminalOutput\b/, 'MobileTerminalOutput class not found');
  const strip = text => stripTypeScriptTypes(
    text.replace(/^[ \t]*import\b.*$/gm, '').replace(/^[ \t]*export\s+/gm, ''));
  const masked = { calls: 0 };
  const maskedDisplay = value => { masked.calls++; return value; };
  const sandbox = {
    maskedDisplay,
    Light: new Proxy({}, { get: (_target, key) => '#' + String(key) }),
    isNativeDark: () => false,
  };
  const ansi = runInNewContext(strip(ansiRaw) + '\n({ AnsiStyle, runColor })', sandbox, { filename: 'MobileAnsi.ets' });
  Object.assign(sandbox, ansi);
  const client = runInNewContext(strip(clientRaw) + '\n({ MobileTerminalOutput })', sandbox, { filename: 'MobileTerminalClient.ets' });
  assert.equal(typeof ansi.AnsiStyle, 'function', 'AnsiStyle class not extracted');
  assert.equal(typeof client.MobileTerminalOutput, 'function', 'MobileTerminalOutput class not extracted');
  return { Output: client.MobileTerminalOutput, AnsiStyle: ansi.AnsiStyle, masked, maskedDisplay };
}

function feed(Output, chunks, ...args) {
  const out = new Output(...args);
  for (const chunk of chunks) out.append(chunk);
  return out;
}
const screen = (Output, input, ...args) => feed(Output, [input], ...args).display();
const runsText = out => out.runs().map(run => run.text).join('');
function styleAt(out, index) {
  let offset = 0;
  for (const run of out.runs()) {
    if (index < offset + run.text.length) return run;
    offset += run.text.length;
  }
  return undefined;
}

const tests = [
  ['inline carriage return keeps suffix', ({ Output }) => {
    assert.equal(screen(Output, 'abcdef' + CR + 'XY'), 'XYcdef');
    const out = feed(Output, ['abcdef', CR + 'XY', CR + 'Z']);
    assert.equal(out.display(), 'ZYcdef');
    assert.equal(screen(Output, 'one' + LF + 'abcdef' + CR + 'XY'), 'one' + LF + 'XYcdef');
    assert.equal(screen(Output, 'abcdef' + CR + 'XY' + LF + 'next'), 'XYcdef' + LF + 'next');
  }],
  ['CRLF collapses to one newline', ({ Output }) => {
    assert.equal(screen(Output, 'abc' + CR + LF + 'def'), 'abc' + LF + 'def');
    assert.equal(feed(Output, ['abc' + CR, LF + 'def']).display(), 'abc' + LF + 'def');
    assert.equal(screen(Output, CR + LF + 'x'), LF + 'x');
    assert.equal(screen(Output, 'a' + CR + LF + CR + LF + 'b'), 'a' + LF + LF + 'b');
  }],
  ['backspace moves cursor and overwrites', ({ Output }) => {
    assert.equal(screen(Output, 'abc' + BS + 'X'), 'abX');
    assert.equal(screen(Output, 'abcdef' + BS.repeat(3) + 'XY'), 'abcXYf');
    assert.equal(screen(Output, 'abcdef' + BS.repeat(3) + 'X'), 'abcXef');
    assert.equal(screen(Output, 'abc' + LF + BS + 'X'), 'abc' + LF + 'X');
  }],
  ['CSI K erase line modes', ({ Output }) => {
    assert.equal(screen(Output, 'abcdef' + ESC + '[3D' + ESC + '[K'), 'abc');
    assert.equal(screen(Output, 'abcdef' + ESC + '[3D' + ESC + '[0K'), 'abc');
    assert.equal(screen(Output, 'abcdef' + ESC + '[3D' + ESC + '[1K'), '    ef');
    assert.equal(screen(Output, 'one' + LF + 'two' + ESC + '[2D' + ESC + '[1K'), 'one' + LF + '  o');
    assert.equal(screen(Output, 'one' + LF + 'two' + ESC + '[1D' + ESC + '[0K'), 'one' + LF + 'tw');
    assert.equal(screen(Output, 'abcdef' + ESC + '[2K'), '');
    assert.equal(screen(Output, 'one' + LF + 'two' + ESC + '[2K'), 'one' + LF);
  }],
  ['CSI G C D cursor movement', ({ Output }) => {
    assert.equal(screen(Output, 'abcdef' + ESC + '[3GX'), 'abXdef');
    assert.equal(screen(Output, 'abcdef' + ESC + '[0GX'), 'Xbcdef');
    assert.equal(screen(Output, 'abcdef' + ESC + '[4GX'), 'abcXef');
    assert.equal(screen(Output, 'abcdef' + ESC + '[2G' + ESC + '[3CX'), 'abcdXf');
    assert.equal(screen(Output, 'abcdef' + ESC + '[3DX'), 'abcXef');
    assert.equal(screen(Output, 'abc' + ESC + '[10DX'), 'Xbc');
    assert.equal(screen(Output, 'ab' + ESC + '[10CX'), 'ab' + ' '.repeat(10)+'X');
    assert.equal(screen(Output, 'ab' + LF + 'cd' + ESC + '[2GX'), 'ab' + LF + 'cX');
  }],
  ['split frames keep partial escapes and CRLF', ({ Output }) => {
    const rich = 'abcdef' + ESC + '[3DX' + CR + LF + ESC + '[31mred' + ESC + '[0m' + EMOJI;
    const single = feed(Output, [rich]);
    const split = feed(Output, rich.split(''));
    assert.equal(split.display(), single.display());
    assert.equal(split.display(), 'abcXef' + LF + 'red' + EMOJI);
    assert.deepEqual(split.runs(), single.runs());
    assert.equal(feed(Output, ['abc', ESC, '[2', 'D', 'X']).display(), 'aXc');
    assert.equal(feed(Output, ['abc' + CR, LF + 'def']).display(), 'abc' + LF + 'def');
    const emoji = feed(Output, [String.fromCharCode(0xD83D), String.fromCharCode(0xDE00)]);
    assert.equal(emoji.display(), EMOJI);
  }],
  ['OSC 8 URLs stay separate from text', ({ Output }) => {
    const url = 'https://example.org/docs';
    const linked = ESC + ']8;id=1;' + url + BEL + 'Read' + ESC + ']8;;' + BEL;
    const out = feed(Output, [...('A' + linked + 'Z')]);
    assert.equal(out.display(),'AReadZ');
    assert.equal(styleAt(out, 1).href,url);
    assert.ok(!styleAt(out, 5).href);
    for (const invalid of ['file:///tmp/a', 'https://user@example.org/', 'javascript:alert(1)', url + 'x'.repeat(2049)]) {
      const ignored = feed(Output,[linked.replace(url,invalid)]);
      assert.equal(ignored.display(),'Read');
      assert.ok(!ignored.runs().some(run=>run.href));
    }
  }],
  ['styles, SGR parameters and OSC stripping', ({ Output, AnsiStyle }) => {
    const out = feed(Output, ['a' + ESC + '[1;31mb' + ESC + '[0mc']);
    assert.equal(out.display(), 'abc');
    assert.equal(runsText(out), 'abc');
    assert.deepEqual({ color: styleAt(out, 0).color, bold: styleAt(out, 0).bold }, { color: 0, bold: false });
    assert.deepEqual({ color: styleAt(out, 1).color, bold: styleAt(out, 1).bold }, { color: 31, bold: true });
    assert.deepEqual({ color: styleAt(out, 2).color, bold: styleAt(out, 2).bold }, { color: 0, bold: false });
    const style = new AnsiStyle();
    assert.equal(style.apply('38;5;196'), true);
    assert.equal(style.color, 0x1FF0000);
    assert.equal(style.apply('38;2;1;2;3'), true);
    assert.equal(style.color, 0x1010203);
    assert.equal(style.apply('48;5;10'), true);
    assert.equal(style.color, 0x1010203);
    assert.equal(style.apply('bad'), false);
    assert.equal(style.apply('38;5;300'), false);
    assert.equal(style.apply('1'.repeat(49)), false);
    assert.equal(screen(Output, 'a' + ESC + ']0;title' + BEL + 'b' + ESC + ']8;;http://x' + BEL + 'link' + ESC + ']8;;' + BEL), 'ablink');
    const splitOsc = feed(Output, ['a' + ESC + ']0;title', ESC + 'b' + BEL + 'c']);
    assert.equal(splitOsc.display(), 'ac');
    const capped = new Output();
    for (let i = 0; i < 320; i++) capped.append(ESC + '[' + (31 + (i % 7)) + 'mx');
    assert.equal(capped.display().length, 320);
    assert.equal(runsText(capped), capped.display());
    assert.ok(capped.runs().length <= 200, 'style boundary cap');
    assert.equal(styleAt(capped, 319).color, 31 + (319 % 7));
  }],
  ['trim caps and UTF-16 integrity', ({ Output }) => {
    const long = new Output();
    const fill = 'x'.repeat(25000);
    long.append(fill);
    assert.equal(long.display().length, 24576);
    assert.equal(long.display(), fill.slice(-24576));

    const scroll = new Output(2, 1);
    scroll.append('l1' + LF + 'l2' + LF + 'l3' + LF + 'l4' + LF + 'l5' + LF);
    assert.equal(scroll.display(), 'l4' + LF + 'l5' + LF);

    const chars = new Output(0, 0);
    chars.append('x'.repeat(140000));
    assert.equal(chars.display().length, 131072);

    const wide = new Output();
    wide.append('abc' + EMOJI.repeat(13000) + 'Z');
    const visible = wide.display();
    assert.ok(visible.length <= 24576 && visible.length >= 24574, 'trim near limit');
    assert.ok(visible.startsWith(EMOJI), 'surrogate pair kept intact at trim cut');
    assert.ok(visible.endsWith('Z'));
    for (let i = 0; i < visible.length; i++) {
      const code = visible.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF) {
        const next = visible.charCodeAt(i + 1);
        assert.ok(next >= 0xDC00 && next <= 0xDFFF, 'lone high surrogate at ' + i);
        i++;
      } else {
        assert.ok(code < 0xDC00 || code > 0xDFFF, 'lone low surrogate at ' + i);
      }
    }

    const styled = new Output();
    styled.append(ESC + '[31m' + 'y'.repeat(24600));
    assert.equal(styled.display().length, 24576);
    assert.equal(runsText(styled), styled.display());
    assert.equal(styleAt(styled, 0).color, 31, 'trimmed style boundary offset');
  }],
  ['backspace keeps surrogate pairs intact', ({ Output }) => {
    const out = feed(Output, ['a' + EMOJI + BS + 'X']);
    assert.equal(out.display(), 'aX');
  }],
  ['wide-cell overwrites, split emoji and column clamping', ({Output}) => {
    assert.equal(screen(Output,'中文'+BS+'X'),'中 X');
    assert.equal(screen(Output,'中文'+CR+'A'),'A 文');
    assert.equal(screen(Output,'中文'+ESC+'[2G'+ESC+'[K'),'');
    assert.equal(screen(Output,'ABCD'+CR+'中'),'中CD');
    assert.equal(screen(Output,'ab'+ESC+'[2K'+'Y'),'  Y');
    assert.equal(screen(Output,'e\u0301b'+CR+'a'),'ab');
    const colored = ESC+'[31m一二三'+CR+ESC+'[32m'+EMOJI;
    const split = feed(Output,colored.split(''));
    assert.equal(split.display(),EMOJI+' 二三');
    assert.equal(styleAt(split,0).color,32);
    assert.equal(styleAt(split,3).color,31);
    const out = new Output();
    out.setColumns(6);
    out.append('A'+ESC+'[999999C'+'B');
    assert.equal(out.display(),'A    B');
  }],
  ['relative movement, repeated frame updates and masking-safe line boundaries', ({Output}) => {
    const start = 'A0000\r\nB0000\r\n';
    const redraw = ESC+'[2A\rA5612'+ESC+'[1B\rB0735\n';
    assert.equal(screen(Output,start+redraw),'A5612\nB0735\n');
    const o = feed(Output,[start,redraw,redraw]);
    assert.equal(o.display(),'A5612\nB0735\n');
    assert.equal(screen(Output,'abcdef\r\nxy'+ESC+'[A!'),'ab!def\nxy');
    assert.equal(screen(Output,'abc\r\nxy'+ESC+'[FZ'+ESC+'[EQ'),'Zbc\nQy');
    assert.equal(screen(Output,'a\r\nb\r\nc'+ESC+'[2F'+ESC+'[K12\r\n34\r\n56'),'12\n34\n56');
    assert.equal(screen(Output,'abc\r\nbcd'+ESC+'[F'+ESC+'[2K'+ESC+'[BZ'),'\nZcd');
  }],
  ['cursor addressing, scrollback and erase display', ({Output}) => {
    const rows='A\nB\nC\nD\nE';
    assert.equal(screen(Output,rows+ESC+'[99FZ',3,3),'A\nB\nZ\nD\nE');
    assert.equal(screen(Output,rows+ESC+'[H#'+ESC+'[99B!',3,3),'A\nB\n#\nD\nE!');
    assert.equal(screen(Output,rows+ESC+'[2;2f?'+ESC+'[1d!',3,3),'A\nB\nC !\nD?\nE');
    assert.equal(screen(Output,'x'+ESC+'[999;2H!',0,3),'x\n\n !');
    assert.equal(screen(Output,rows+ESC+'[2;1H'+ESC+'[J',3,3),'A\nB\nC\n\n');
    assert.equal(screen(Output,rows+ESC+'[2;1H'+ESC+'[1J',3,3),'A\nB\n\n\nE');
    assert.equal(screen(Output,rows+ESC+'[2J'+ESC+'[Hreset',3,3),'A\nB\nreset\n\n');
    assert.equal(screen(Output,rows+ESC+'[3J'+ESC+'[H#',3,3),'#\nD\nE');
    const o=feed(Output,[rows+ESC+'[H'],10,3);
    o.clear();o.append('first');
    assert.equal(o.display(),'first');
  }],
  ['keyboard viewport distinguishes screen erase from scrollback erase', ({Output})=>{
    const command = ESC+'[2J'+ESC+'[HOLD\r\nOLD\r\n'+ESC+'[2F'+ESC+'[JREADY73\r\n$ ';
    const o = feed(Output,['previous\n$ printf\n',command],100,2);
    assert.equal(o.display(),'previous\nOLD\nREADY73\n$ ');
    o.setRows(3);
    o.append(ESC+'[2J'+ESC+'[H'+ESC+'[3JREADY84\r\n$ ');
    assert.equal(o.display(),'READY84\n$ \n');
    o.setRows(9);
    o.append(command);
    assert.equal(o.display(),'READY73\n$ \n');
    const edge = new Output(100,4);
    edge.setColumns(20);
    edge.append(ESC+'[999;999H!');
    assert.equal(edge.display(),'\n\n\n'+' '.repeat(19)+'!');
  }],
  ['cross-row SGR, Unicode, splitting and resize', ({Output})=>{
    const stream=ESC+'[31m中文原稿\r\n'+ESC+'[32msecond\r\n'+ESC+'[34mthird'+ESC+'[2F'+
      ESC+'[35m'+EMOJI+'ABC'+ESC+'[E'+ESC+'[2K'+ESC+'[33m短';
    const o=feed(Output,[stream],5,3);
    assert.equal(o.display(),EMOJI+'ABC原稿\n短\nthird');
    const split=feed(Output,stream.split(''),5,3);
    assert.deepEqual(split.runs(),o.runs());
    assert.equal(runsText(o),o.display());
    for(const [word,color] of [[EMOJI,35],['原稿',31],['短',33],['third',34]]) {
      assert.equal(styleAt(o,o.display().indexOf(word)).color,color);
    }
    o.append(ESC+'[H');o.setRows(2);o.append('Z');
    assert.ok(o.display().startsWith(EMOJI+'ABC原稿\nZ'));
  }],
  ['pending margin and wide glyphs preserve logical lines', ({Output}) => {
    function layout(data) {
      const o = new Output(30, 4);
      o.setColumns(6);
      o.append(data);
      return o;
    }
    const examples = [
      ['abcdef'+CR+'X','Xbcdef'],
      ['abcdef'+BS+'X','abcdXf'],
      ['abcdef'+ESC+'[CX','abcdeX'],
      ['abcdef'+ESC+'[2DX','abcXef'],
      ['abcdef'+ESC+'[KZ','abcdefZ'],
      ['abcdef'+CR+LF+'Z','abcdef\nZ'],
      ['abcdefg'+CR+'Z','abcdefZ'],
      ['abcde中123'+CR+'Z','abcde Z 123'],
      ['abcde中123','abcde中123'],
      ['abcde中123'+CR+ESC+'[CZ','abcde  Z123'],
      ['abcd中Q'+BS+'Z','abcd中Z'],
      ['abcdefghi'+ESC+'[F'+CR+LF+'Z','abcdef\nZhi'],
      ['abcdefghi'+ESC+'[2K','abcdef\n'],
      ['abcde'+EMOJI+'X'+CR+'Q','abcde'+EMOJI+'Q'],
      [ESC+'[6G7A2468'+CR+'B','     7B2468'],
      ['12345678'+ESC+'[F'+ESC+'[6GZY','12345ZY8']
    ];
    for (const [raw, expected] of examples) {
      const o = layout(raw);
      assert.equal(o.display(),expected,JSON.stringify(raw));
      const split=layout('');
      for(const unit of raw.split('')) split.append(unit);
      assert.equal(split.display(),expected);
      assert.deepEqual(split.runs(),o.runs());
    }
    const c = layout(ESC+'[31mabcde中A'+ESC+'[F'+ESC+'[32mX');
    assert.equal(c.display(),'Xbcde中A');
    assert.equal(styleAt(c,0).color,32);
    assert.equal(styleAt(c,5).color,31);
    assert.equal(runsText(c),c.display());
  }],
  ['physical scrollback and resize keep logical offsets', ({Output}) => {
    const o = new Output(0,2);
    o.setColumns(6);
    o.append('abcdefghijklmn');
    assert.equal(o.display(),'ghijklmn');
    o.setColumns(8);
    o.append(CR+'Z');
    assert.equal(o.display(),'Zhijklmn');
    o.clear();
    o.append('first\r\n'+ESC+'[4G');
    o.setColumns(6);
    o.append('X');
    assert.equal(o.display(),'first\n   X');
    const r = new Output(5,4);
    r.setColumns(6);
    r.append('abcdefghi'+ESC+'[2D');
    r.setColumns(4);
    r.append('Q');
    assert.equal(r.display(),'abcdefgQi');
    r.append(ESC+'[2FZ');
    assert.equal(r.display(),'ZbcdefgQi');
    r.clear();
    r.append('\n\n'+ESC+'[1;4H中');
    assert.equal(r.display(),'中\n');
  }],
  // The bundled xterm-headless throws on ED1 at the bottom-right margin in these cases.
  // Check that ED1 clears only visible cells and subsequent writes retain their full text.
  ['bottom-right ED1 preserves scrollback and accepts new data', ({Output}) => {
    for (const prefix of ['first\r\n中文AB\r\n😀test','line1\r\nline2\r\nline3\r\nline4\r\nline5','first\r\nsecond\r\n','一二三']) {
      for (const value of ['X','文','😀','qr\r\nTX','']) {
        const output = new Output(20,4);
        output.setColumns(20);
        output.append(prefix+ESC+'[999;999H'+ESC+'[1J');
        const history = prefix.startsWith('line1') ? 'line1\n' : '';
        assert.equal(output.display(),history+'\n\n\n');
        output.append(value);
        const remaining = output.display().slice(history.length).trimStart();
        assert.equal(remaining,value.replaceAll('\r',''));
      }
    }
  }],
  ['alternate screen restores the main buffer, rendition and scrollback', ({Output}) => {
    const enter=ESC+'[?1049h',exit=ESC+'[?1049l';
    const o=new Output(6,3);
    o.append('a\r\nb\r\nc\r\n'+ESC+'[31;1mM571');
    const main=o.display();
    o.append(enter+ESC+'[2J'+ESC+'[H'+ESC+'[32;22mA923');
    assert.equal(o.display().trimEnd(),'A923');
    assert.equal(o.screenVersion,1);
    o.append(enter);
    assert.equal(o.display().trimEnd(),'A923');
    assert.equal(o.screenVersion,1);
    o.append('\r\n1\r\n2\r\n3\r\n4');
    assert.equal(o.display(),'2\n3\n4');
    o.append(exit+exit+'D285');
    assert.equal(o.screenVersion,2);
    assert.equal(o.display(),main+'D285');
    assert.equal(styleAt(o,main.length).color,31);
    assert.equal(styleAt(o,main.length).bold,true);
    assert.equal(runsText(o),o.display());
    o.append(enter);
    assert.equal(o.display().trim(),'');
    o.append('discard');
    o.clear();
    assert.equal(o.display(),'');
    o.setColumns(20);o.setRows(5);
    o.append(exit);
    assert.equal(o.display(),main+'D285');
  }],
  ['mode sequences split at every unit and ignored inside OSC', ({Output})=>{
    for (const mode of [47,1047,1049]){
      const open=ESC+'[?25;'+mode+'h', close=ESC+'[?'+mode+';25l';
      const command='main'+open+ESC+'[H'+ESC+'[32mZ'+close+'!';
      const split=feed(Output,command.split(''),20,5);
      assert.equal(split.display(),mode===1049?'main!':'m!in');
      assert.equal(split.screenVersion,2);
      assert.deepEqual(split.runs(),feed(Output,[command],20,5).runs());
      const hidden=feed(Output,['original'+ESC+']0;'+open,BEL+'ok']);
      assert.equal(hidden.display(),'originalok');
      assert.equal(hidden.screenVersion,0);
    }
  }],
  ['saved cursors are screen-local and follow scrollback trimming', ({Output})=>{
    for (const [save,restore] of [[ESC+'7',ESC+'8'],[ESC+'[s',ESC+'[u'],[ESC+'[?1048h',ESC+'[?1048l']]) {
      const o=feed(Output,[ESC+'[31mA',save,'B'+ESC+'[32mC',restore,'X']);
      assert.equal(o.display(),'AXC');
      assert.equal(styleAt(o,1).color,31);
      assert.equal(styleAt(o,2).color,32);
      const trimmed=feed(Output,['a\r\nb'+save+'\r\nc\r\nd\r\ne'+restore+'!'],0,2);
      assert.equal(trimmed.display(),'d!\ne');
    }
  }],
  ['input modes track DECCKM, bracketed paste, mouse reporting and SGR', ({ Output }) => {
    const o = new Output(0, 5);
    assert.equal(o.appCursor, false);
    assert.equal(o.bracketedPaste, false);
    assert.equal(o.mouseMode, '');
    assert.equal(o.mouseSgr, false);
    o.append(ESC+'[?1h'+ESC+'[?2004h'+ESC+'[?1000h'+ESC+'[?1006h');
    assert.equal(o.appCursor, true);
    assert.equal(o.bracketedPaste, true);
    assert.equal(o.mouseMode, '1000');
    assert.equal(o.mouseSgr, true);
    assert.equal(o.display(), '');
    o.append(ESC+'[?1002h');
    assert.equal(o.mouseMode, '1002');
    o.append(ESC+'[?1000l');
    assert.equal(o.mouseMode, '1002', 'disabling a different mouse mode keeps the active one');
    o.append(ESC+'[?1002l');
    assert.equal(o.mouseMode, '');
    o.append(ESC+'[?1003h'+ESC+'[?1006l'+ESC+'[?1l'+ESC+'[?2004l');
    assert.equal(o.mouseMode, '1003');
    assert.equal(o.mouseSgr, false);
    assert.equal(o.appCursor, false);
    assert.equal(o.bracketedPaste, false);
    o.append(ESC+']0;'+ESC+'[?1h'+BEL+'text');
    assert.equal(o.appCursor, false, 'modes inside OSC are ignored');
    assert.equal(o.display(), 'text');
    const alt = new Output(0, 5);
    alt.append(ESC+'[?1h'+ESC+'[?1049h'+ESC+'[?1l');
    assert.equal(alt.appCursor, false, 'mode state is terminal-global across screens');
  }],
  ['maskedDisplay mock is identity', ({ Output, masked }) => {
    const out = feed(Output, ['secret-token-42' + CR + 'X']);
    const before = masked.calls;
    assert.equal(out.display(), 'Xecret-token-42');
    assert.ok(masked.calls > before, 'display() must call the mocked maskedDisplay');
    assert.equal(out.runs().length, 0, 'unstyled output uses the plain transcript');
  }],
];

function runSuite(ctx) {
  for (const [name, body] of tests) {
    const before = ctx.masked.calls;
    try {
      body(ctx);
    } catch (error) {
      error.message = name + ': ' + error.message;
      throw error;
    }
    assert.ok(ctx.masked.calls > before, name + ': display() did not use mocked maskedDisplay');
  }
  return tests.length;
}

function selfTest() {
  const source = read(MOBILE + 'MobileTerminalClient.ets');
  for (const [before, after] of [
    ['if (this.alternate) return this.alternate.display();', ''],
    ['if (mode !== 1049)', 'if (true)'],
    ['this.savedColor = this.style.color;', 'this.savedColor = 0;'],
    ['this.up = this.breaks.length - next;', 'this.up = 0;'],
    ['this.shiftBreaks(index, replacement.length - (end - start));', ''],
    ['this.trim(this.rowStart(top));',''],
    ['this.soft[index - 1] && replacement.length', 'false && replacement.length'],
    ['this.addBreak(text.length, true);','this.addBreak(text.length, false);'],
    ['column + size > this.columns', 'column + size >= this.columns'],
    ['if (this.cursor >= this.columns) this.cursor = this.columns - 1;', ''],
    ['if (start === this.text.length) target = this.breaks.length;', ''],
    ['this.cursor = 0;', 'this.cursor = -1;'],
    ["screen.move(text, 'D', 1);", ''],
    ['screen.overwrite(text, \'\', Number(this.params))', 'text'],
    ['this.cursor + 1 : Number.MAX_SAFE_INTEGER', 'this.cursor : Number.MAX_SAFE_INTEGER'],
    ['Math.min(count, this.columns) - 1', 'Math.min(count, this.columns)'],
    ['Math.min(this.columns - 1, this.cursor + count)', 'this.cursor + count'],
    ['this.pendingHigh + chunk', 'chunk'],
    ['(cp >= 0x2e80', '(cp >= 0x10000'],
    ['for (const ink of tail) this.ink.push(ink);','']
  ]) {
    const broken = source.replace(before, after);
    assert.notEqual(broken, source, before);
    const ctx = extract(broken);
    assert.throws(() => runSuite(ctx), assert.AssertionError, before);
  }
  console.log('ok terminal screen self-test - 20 mutations');
}

const ctx = extract();
if (process.argv.includes('--self-test')) selfTest();
const total = runSuite(ctx);
console.log('ok mobile-terminal-screen - ' + total + ' groups');
