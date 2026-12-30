import type { TexNode } from './MobileTex';

/** 以数学轴为 y=0，保留上下不对称的占用，分数线和运算符自然对齐。 */
export class TexInk {
  text: string = '';
  italic: boolean = false;
  size: number = 0;
  x: number = 0;
  y: number = 0;
  dx: number = 0;
  dy: number = 0;
}

export class TexBox {
  width: number = 0;
  above: number = 0;
  below: number = 0;
  ink: TexInk[] = [];

  place(child: TexBox, x: number, y: number): void {
    this.width = Math.max(this.width, x + child.width);
    this.above = Math.max(this.above, child.above - y);
    this.below = Math.max(this.below, child.below + y);
    for (const part of child.ink) {
      part.x += x;
      part.y += y;
      this.ink.push(part);
    }
  }

  rule(x: number, y: number, endX: number, endY: number, size: number): void {
    const part = new TexInk();
    part.x = x;
    part.y = y;
    part.dx = endX - x;
    part.dy = endY - y;
    part.size = Math.max(1, size * 0.062);
    this.ink.push(part);
    this.width = Math.max(this.width, x, endX);
    this.above = Math.max(this.above, -y, -endY);
    this.below = Math.max(this.below, y, endY);
  }
}

export type TexMeasure = (text: string, size: number, italic: boolean) => number;

function glyph(text: string, em: number, italic: boolean, measure: TexMeasure): TexBox {
  const box = new TexBox();
  if (!text) { return box; }
  const sign = /^[=+−±×÷<>≤≥→≈≠∈]$/.test(text);
  const padding = em * (sign ? 0.18 : 0.025);
  const part = new TexInk();
  part.text = text;
  part.italic = italic;
  part.size = em;
  part.x = padding;
  part.y = 0.28 * em;
  box.width = measure(text, em, italic) + 2 * padding + (italic ? 0.07 * em : 0);
  box.above = 0.63 * em;
  box.below = 0.56 * em;
  box.ink.push(part);
  return box;
}

export function texLayout(node: TexNode, em: number, measure: TexMeasure): TexBox {
  const box = new TexBox();
  const children = node.children;
  if (node.kind === 'row') {
    for (const child of children) {
      box.place(texLayout(child, em, measure), box.width, 0);
    }
  } else if (node.kind === 'frac') {
    const top = texLayout(children[0], Math.max(10, em * 0.91), measure);
    const bottom = texLayout(children[1], Math.max(10, em * 0.91), measure);
    const width = Math.max(top.width, bottom.width) + em * 0.46;
    box.place(top, (width - top.width) / 2, -top.below - em * 0.11);
    box.place(bottom, (width - bottom.width) / 2, bottom.above + em * 0.11);
    box.rule(em * 0.08, 0, width - em * 0.08, 0, em);
    box.width = width;
  } else if (node.kind === 'sqrt') {
    const inside = texLayout(children[0], em, measure);
    const top = -inside.above - 0.08 * em;
    const bottom = inside.below - 0.06 * em;
    box.place(inside, em * 0.99, 0);
    box.rule(0.06 * em, 0, 0.24 * em, -0.10 * em, em);
    box.rule(0.24 * em, -0.10 * em, 0.48 * em, bottom, em * 1.55);
    box.rule(0.48 * em, bottom, 0.87 * em, top, em);
    box.rule(0.87 * em, top, box.width + 0.08 * em, top, em);
  } else if (node.kind === 'scripts') {
    const base = texLayout(children[0], em, measure);
    const scale = Math.max(9, em * 0.68);
    const up = texLayout(children[1], scale, measure);
    const down = texLayout(children[2], scale, measure);
    const limits = children[0].kind === 'big' && children[0].text !== '∫';
    const width = limits ? Math.max(base.width, up.width, down.width) : base.width;
    box.place(base, (width - base.width) / 2, 0);
    if (up.width) {
      box.place(up, limits ? (width - up.width) / 2 : base.width,
        limits ? -base.above - up.below : -Math.max(em * 0.45, base.above - up.above * 0.55));
    }
    if (down.width) {
      box.place(down, limits ? (width - down.width) / 2 : base.width,
        limits ? base.below + down.above : Math.max(em * 0.38, base.below - down.below * 0.55));
    }
  } else if (node.kind === 'delim') {
    const inside = texLayout(children[0], em, measure);
    const height = Math.max(em, inside.above + inside.below);
    const mid = (inside.below - inside.above) / 2;
    box.place(glyph(node.text.charAt(0), height, false, measure), 0, mid);
    box.place(inside, box.width, 0);
    box.place(glyph(node.text.charAt(1), height, false, measure), box.width, mid);
  } else {
    return glyph(node.text, node.kind === 'big' ? em * 1.42 : em, node.kind === 'var', measure);
  }
  return box;
}
