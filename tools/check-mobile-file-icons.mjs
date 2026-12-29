#!/usr/bin/env node
/** FileTypeIcon / code-file-types (.52), using only the basename available on attachment cards. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../phone/src/main/' + name, import.meta.url), 'utf8');
const source = read('ets/mobile/MobileFileArtwork.ets');
function checkSvg(name, svg) {
  assert.match(svg, /^<svg [^>]*viewBox="0 0 (20 20|28 28)"/);
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|href="(?!#)|\bvar\(|\bon\w+=|url\((?!#)|currentColor/i);
  for (const [,id] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(svg.includes('id="' + id + '"'), name);
  assert.equal((svg.match(/<svg(?=[\s/>])/gi) || []).length, 1, name + ': nested <svg>');
  assert.equal((svg.match(/<\/svg\s*>/gi) || []).length, 1, name + ': nested </svg>');
}
function verify(code) {
  const get = runInNewContext(stripTypeScriptTypes(code.replace('export function', 'function')) + '\nfileArtwork',
    { $r: name => name.replace(/^app\.media\.dsh_file_/, '') });
  for (const [name, type] of Object.entries({
    'work/统计.CSV':'excel', 'test.tsv':'excel', '预算.XLSX':'excel', 'x.Docx':'word', 'deck.PPT':'ppt',
    'config.YAML':'yaml', 'deploy.yml':'yaml', 'Index.ETS':'code',
    'a.pdf':'pdf', 'readme':'markdown', 'demo.HTML':'html', 'avatar.heic':'image', 'clip.mov':'video',
    'src\\main.py':'python', 'a.tsx':'react', 'x.component.ts':'angular', 'src/x.ts':'typescript',
    '.env.local':'env', 'Dockerfile.dev':'docker', 'package.json':'node', 'data.json5':'json',
    'a.ZIP':'sys.media.ic_grid_zip', 'sound.MP3':'sys.media.ic_grid_mp3', 'x.txt':'sys.media.ic_grid_txt',
    'a.tar.gz':'sys.media.ohos_ic_normal_white_grid_compress', 'calendar.ics':'sys.media.ohos_ic_normal_white_grid_calendar',
    'constructor':'sys.media.ic_grid_unknown', 'x.__proto__':'sys.media.ic_grid_unknown', 'folder.docx/readme.':'sys.media.ic_grid_unknown', 'a.pdf.exe':'sys.media.ic_grid_unknown'
  })) assert.equal(get(name), type, name);
  assert.equal(get('a.csv', true),'folder');
  assert.equal(get('blob', false, true),'image');
  const all = new Set(Array.from(code.matchAll(/app\.media\.(dsh_file_\w+)/g), m => m[1]));
  assert.ok(all.size >= 57);
  for (const name of all) checkSvg(name, read('resources/base/media/' + name + '.svg'));
  return all;
}
const assets = verify(source);
if (process.argv.includes('--self-test')) {
  for (const from of ["case 'zip':", "case 'csv':", "case 'package.json':", "case 'tsx':"]) {
    assert.throws(() => verify(source.replace(from, '')), assert.AssertionError);
  }
  for (const name of assets) {
    const svg = read('resources/base/media/' + name + '.svg');
    const mutated = svg.replace(/<\/svg>/i, '<svg viewBox="0 0 20 20"></svg></svg>');
    assert.notEqual(mutated, svg, name);
    assert.throws(() => checkSvg(name, mutated), assert.AssertionError, name);
  }
}
console.log('PASS WebUI file icons, precedence, media resources and fallback');
