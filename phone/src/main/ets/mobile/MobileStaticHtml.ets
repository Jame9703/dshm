import { inlineImagePixels } from './MobileHtmlImage';

const DEFAULT_CSS: string = ':root{color-scheme:light dark;--dsh-bg:#f5f6f8;--dsh-fg:#1b1f27;--dsh-muted:#5c6675;--dsh-card:#fff;--dsh-line:#e2e6ec;--dsh-accent:#2563eb;--dsh-code:#eef1f5}' +
  '@media (prefers-color-scheme:dark){:root{--dsh-bg:#101318;--dsh-fg:#e6eaf0;--dsh-muted:#9aa5b4;--dsh-card:#171c24;--dsh-line:#2a313c;--dsh-accent:#7aa2ff;--dsh-code:#1a212b}}' +
  '*{box-sizing:border-box}' +
  'html{-webkit-text-size-adjust:100%;text-size-adjust:100%}' +
  'body{margin:0;background:var(--dsh-bg);color:var(--dsh-fg);font:16px/1.72 -apple-system,BlinkMacSystemFont,"HarmonyOS Sans SC","PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;overflow-wrap:anywhere;word-break:break-word}' +
  '.dsh-html-preview{max-width:860px;margin:0 auto;padding:16px 16px calc(28px + env(safe-area-inset-bottom));overflow-x:auto}' +
  'h1,h2,h3,h4,h5,h6{margin:1.2em 0 .5em;line-height:1.35;font-weight:700}h1{font-size:1.65rem}h2{font-size:1.4rem}h3{font-size:1.22rem}h4,h5,h6{font-size:1.05rem}' +
  'p{margin:.7em 0}div,section,article,aside,header,footer,main,nav{min-width:0}' +
  'ul,ol{margin:.6em 0;padding-left:1.5em}li{margin:.28em 0}dl,dd,dt{margin:.4em 0}' +
  'table{width:100%;border-collapse:collapse;margin:.9em 0;font-size:.94rem}' +
  'th,td{border:1px solid var(--dsh-line);padding:7px 10px;text-align:left;vertical-align:top}th{background:var(--dsh-code);font-weight:600}' +
  'blockquote{margin:.9em 0;padding:.55em 1em;border-left:4px solid var(--dsh-accent);border-radius:0 10px 10px 0;background:var(--dsh-card);color:var(--dsh-muted)}' +
  'pre{margin:.9em 0;padding:12px 14px;background:var(--dsh-code);border:1px solid var(--dsh-line);border-radius:12px;overflow-x:auto;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;overflow-wrap:normal;word-break:normal}' +
  'code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em;background:rgba(128,128,128,.16);color:inherit;padding:.1em .35em;border-radius:6px}pre code{padding:0;background:none;border:0;font-size:inherit}' +
  'hr{border:0;border-top:1px solid var(--dsh-line);margin:1.2em 0}' +
  'figure{margin:.9em 0}figcaption{font-size:.88rem;color:var(--dsh-muted);margin-top:.4em}' +
  'details{margin:.8em 0;padding:.5em .8em;background:var(--dsh-card);border:1px solid var(--dsh-line);border-radius:10px}summary{cursor:pointer;font-weight:600}' +
  'mark{background:#ffe58a;color:#222;padding:0 .15em;border-radius:4px}' +
  'kbd,samp,var{font-family:ui-monospace,monospace}q{quotes:"“" "”"}' +
  'center{display:block;text-align:center}img{max-width:100%;height:auto;vertical-align:middle}.dsh-img-alt{display:inline-block;flex-shrink:0;max-width:45%;opacity:.75}' +
  '@media (max-width:520px){.dsh-html-preview{padding-left:12px;padding-right:12px}th,td{padding:6px 8px}}';

function buildDocument(body: string, userCss: string, images: boolean): string {
  const imgPolicy = images ? 'img-src data:; ' : '';
  let styles: string = '<style>' + DEFAULT_CSS + '</style>';
  if (userCss.length > 0) {
    styles += '<style>' + userCss + '</style>';
  }
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' + imgPolicy + 'style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
    '<meta name="color-scheme" content="light dark">' +
    styles + '</head><body><main class="dsh-html-preview">' +
    body + '</main></body></html>';
}

// Only emit known layout tags. Images have a separate restricted path.
const ELEMENTS: Set<string> = new Set<string>((
  'div span p section article aside header footer main nav h1 h2 h3 h4 h5 h6 blockquote pre code figure figcaption ' +
  'details summary address center ul ol li dl dt dd table caption thead tbody tfoot tr th td colgroup col ' +
  'b strong i em u s del ins mark small sub sup kbd samp var cite abbr q time bdi bdo ruby rt rp br hr wbr'
).split(' '));
const SKIP: Set<string> = new Set<string>((
  'script title textarea iframe noscript form svg math template select object canvas applet frameset picture video audio button dialog'
).split(' '));

function staticCss(css: string): boolean {
  return css.length <= 12000 && !/[<>\\@&\x00]|\/\*|(?:url|image|image-set|cross-fade|src|expression|element)\s*\(/i.test(css);
}

// Leave responsive rules intact only for simple viewport or color-scheme
// conditions. All declarations still pass through the same URL/escape guard.
function staticStyleSheet(css: string): boolean {
  if (css.length > 12000) { return false; }
  const media = /(^|})\s*@media\s*\(\s*(?:(?:max|min)-width\s*:\s*\d{1,4}px|prefers-color-scheme\s*:\s*(?:light|dark))\s*\)\s*(?=\{)/gi;
  return staticCss(css.replace(media, '$1'));
}

function layoutAttributes(raw: string): string {
  let result: string = '';
  if (raw.length > 2048) { return ''; }
  const pairs = /\s+([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g;
  let pair: RegExpExecArray | null = pairs.exec(raw);
  while (pair) {
    const key = pair[1].toLowerCase();
    const value = pair[2] ?? pair[3] ?? pair[4] ?? '';
    if (((key === 'class' || key === 'id') && /^[\w -]{1,256}$/.test(value)) ||
      ((key === 'colspan' || key === 'rowspan') && /^[1-9]\d?$/.test(value)) ||
      (key === 'style' && !/["{}]/.test(value) && staticCss(value))) {
      result += ' ' + key + '="' + value + '"';
    }
    pair = pairs.exec(raw);
  }
  return result;
}

class HtmlImageBudget {
  count: number = 0;
  pixels: number = 0;
}

// Rebuild an img from one validated raster source. Never pass through srcset,
// event handlers, links, user styles or a relative path to the Web controller.
function staticImage(tag: string, budget: HtmlImageBudget): string {
  const attribute = /^\s+([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/;
  let src: string | undefined = undefined;
  let alt = '';
  let width = '';
  let classes = '';
  let rest = tag.slice(4);
  for (let i = 0; i < 64; i++) {
    const pair = attribute.exec(rest);
    if (!pair) { break; }
    const key = pair[1].toLowerCase();
    const value = pair[2] ?? pair[3] ?? pair[4] ?? '';
    if (key === 'src') {
      if (src !== undefined) { return ''; }
      src = value;
    } else if (key === 'alt') {
      alt = value.slice(0, 256).replace(/[\uD800-\uDBFF]$/, '').replace(/&/g, '&amp;')
        .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    } else if (key === 'class' && /^[\w -]{1,256}$/.test(value)) {
      classes = ' class="' + value + '"';
    } else if (key === 'width' && /^[1-9]\d{0,3}$/.test(value) && Number(value) <= 4096) {
      width = ' width="' + value + '"';
    }
    rest = rest.slice(pair[0].length);
  }
  if (!/^\s*\/?>$/.test(rest)) { return ''; }
  const data = /^data:(image\/(?:png|jpeg));base64,([a-zA-Z0-9+/]+={0,2})$/i.exec(src ?? '');
  const fallback = alt ? '<span class="dsh-img-alt">' + alt + '</span>' : '';
  if (!data || budget.count >= 8) { return fallback; }
  const mime = data[1].toLowerCase();
  const pixels = inlineImagePixels(mime, data[2]);
  if (!pixels || budget.pixels + pixels > 8000000) { return fallback; }
  budget.count++;
  budget.pixels += pixels;
  return '<img src="data:' + mime + ';base64,' + data[2] + '" alt="' + alt + '"' + classes + width + '>';
}

// Bounded token scan. Quotes inside a tag cannot terminate it. If parsing fails
// or a document is only a script shell, the reader keeps its original source view.
export function staticHtmlDocument(source: string): string {
  if (!source || source.length > 48000) { return ''; }
  const tokens = /<!--[\s\S]*?-->|<(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+|</g;
  const body: string[] = [];
  const images = new HtmlImageBudget();
  const css: string[] = [];
  let visible: boolean = false;
  let count: number = 0;
  let token: RegExpExecArray | null = tokens.exec(source);
  while (token) {
    const part = token[0];
    if (++count > 8000) { return ''; }
    if (!part.startsWith('<') || part === '<') {
      body.push(part === '<' ? '&lt;' : part);
      if (part.trim()) { visible = true; }
    } else {
      const tag = /^<(\/?)([a-zA-Z][\w:-]*)(?=[\s/>])/.exec(part);
      if (tag) {
        const name = tag[2].toLowerCase();
        if (name === 'img' && !tag[1]) {
          const image = staticImage(part, images);
          if (image) { body.push(image); visible = true; }
        } else if (ELEMENTS.has(name)) {
          body.push(tag[1] ? '</' + name + '>' : '<' + name + layoutAttributes(part) + '>');
        } else if (!tag[1] && (name === 'style' || SKIP.has(name)) && !part.endsWith('/>')) {
          const close = new RegExp('</' + name + '\\s*>', 'ig');
          close.lastIndex = tokens.lastIndex;
          const end = close.exec(source);
          if (!end) { return ''; }
          if (name === 'style') {
            const sheet = source.slice(tokens.lastIndex, end.index);
            if (staticStyleSheet(sheet)) { css.push(sheet); }
          }
          tokens.lastIndex = close.lastIndex;
        }
      }
    }
    token = tokens.exec(source);
  }
  return visible ? buildDocument(body.join(''), css.join('\n'), images.count > 0) : '';
}
