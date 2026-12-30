import { MdBlockKind, parseInline } from 'appstate';
import type { MdBlock } from 'appstate';
import { inlineTexText } from './MobileInlineTex';
import { parseTex } from './MobileTex';
import type { TexNode } from './MobileTex';

export interface DisplayFormula {
  source: string;
  node: TexNode;
}

/** 只对已结束回复排版。保留 block.text，全文复制、分享和朗读仍使用原始 Markdown。 */
export function settledMath(blocks: MdBlock[], formulas: Map<number, DisplayFormula>): MdBlock[] {
  const out: MdBlock[] = [];
  for (const block of blocks) {
    if (block.kind === MdBlockKind.CODE) {
      if (block.closed && block.lang === 'math' && formulas.size < 16) {
        const node = parseTex(block.text);
        if (node) { formulas.set(out.length, { source: block.text, node: node }); }
      }
      out.push(block);
      continue;
    }
    const text = block.text;
    if ((!text.includes('$') && !text.includes('\\(') && !text.includes('\\[')) || text.length > 32768) {
      out.push(block);
      continue;
    }
    if (block.kind !== MdBlockKind.PARAGRAPH || (!text.includes('$$') && !text.includes('\\[')) ||
      text.includes('`')) {
      const formatted = inlineTexText(text);
      if (formatted !== text) { block.spans = parseInline(formatted); }
      out.push(block);
      continue;
    }
    // 同段正文中的独立公式行分开绘制。普通列表、链接和代码不进入此分支。
    const lines = text.split('\n');
    let first = 0;
    for (let i = 0; i < lines.length && formulas.size < 16; i++) {
      const line = lines[i].trim();
      const dollar = line.startsWith('$$') && !line.startsWith('$$$');
      if (!dollar && !line.startsWith('\\[')) { continue; }
      const close = dollar ? '$$' : '\\]';
      let group = line;
      let last = i;
      while ((group.length < 4 || !group.endsWith(close)) && last + 1 < lines.length && group.length < 2048) {
        if (lines[last + 1].trimStart().startsWith(dollar ? '$$' : '\\[') && lines[last + 1].trim() !== close) { break; }
        group += '\n' + lines[++last].trimEnd();
      }
      if (!group.endsWith(close) || group.length < 5 || group.length > 2048) { continue; }
      const source = group.slice(2, -2).trim();
      if (source.includes(close) || !source) { continue; }
      const node = parseTex(source);
      if (!node) { continue; }
      if (i > first) { out.push(mathParagraph(lines.slice(first, i).join('\n'))); }
      formulas.set(out.length, { source: source, node: node });
      out.push(mathParagraph(group));
      i = last;
      first = last + 1;
    }
    if (!first) {
      const formatted = inlineTexText(text);
      if (formatted !== text) { block.spans = parseInline(formatted); }
      out.push(block);
    } else if (first < lines.length) {
      out.push(mathParagraph(lines.slice(first).join('\n')));
    }
  }
  return out;
}

function mathParagraph(text: string): MdBlock {
  return { kind: MdBlockKind.PARAGRAPH, marker: '', lang: '', ordered: false, level: 0, closed: true,
    text: text, spans: parseInline(inlineTexText(text)) };
}
