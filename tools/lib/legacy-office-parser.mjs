import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const imports = [
  "import { taskpool } from '@kit.ArkTS';",
  "import { compoundStream } from './MobileCompound';",
  "import type { OfficeBlock } from './MobileOfficeText';",
];

// Keep each parser's constants private. Check the module boundary before erasing
// types, including type-only imports and any new dependencies added on mobile.
function compile(name, dependencies, functions) {
  const file = new URL('../../phone/src/main/ets/mobile/Mobile' + name + '.ets', import.meta.url);
  const source = readFileSync(file, 'utf8').replace(/\r\n?/g, '\n');
  const declarations = source.match(/^[ \t]*(?:import|export)\b.*$/gm) ?? [];
  const anchors = [...dependencies, ...functions.map(fn => 'export function ' + fn + '(')];
  if (declarations.length !== anchors.length || declarations.some((line, i) =>
    i < dependencies.length ? line !== anchors[i] : !line.startsWith(anchors[i]))) {
    throw new Error('Mobile' + name + '.ets: unexpected parser imports or exports');
  }
  return stripTypeScriptTypes(source.replace(/^import .*$/gm, '').replace(/^export function /gm, 'function '));
}

// Only static JS is packaged. No TypeScript compiler, WASM or eval on device.
// The host terminates the entire worker on cancellation.
export function buildLegacyOfficeParser() {
  return Buffer.from([
    "'use strict';",
    '// Generated from the mobile Office readers by place-host-app.mjs.',
    'const taskpool = { Task: { isCanceled: () => false } };',
    'const compoundStream = (() => {',
    compile('Compound', [], ['workbookStream', 'compoundStream']),
    'return compoundStream; })();',
    ...['Word', 'Slides'].map(name => {
      const fn = name === 'Word' ? 'legacyWordBlocks' : 'legacySlideBlocks';
      return ['exports.' + fn + ' = (() => {', compile('Legacy' + name, imports, [fn]), 'return ' + fn + '; })();'].join('\n');
    }),
    ''
  ].join('\n'));
}
