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
    ['this.cursor = 0;', 'this.cursor = -1;'],
    ["this.move(text, 'D', 1);", ''],
    ['this.overwrite(text, \'\', Number(this.params))', 'text'],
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
  console.log('ok terminal screen self-test - 9 mutations');
}

const ctx = extract();
if (process.argv.includes('--self-test')) selfTest();
const total = runSuite(ctx);
console.log('ok mobile-terminal-screen - ' + total + ' groups');
