/** Mask recognized values in presentation text without changing offsets. Never store or log matched values. */
export interface DisplayPiece {
  text: string;
  hidden: boolean;
  start: number;
  end: number;
}

// The formats in .52 dsh-client-ui-secret-mask. All alternatives start with
// a literal. Only sk- needs a word boundary for task-/disk- identifiers.
// Keep recognizing other tokens adjacent to text after stripping control codes.
function displayPattern(): RegExp {
  return /-----BEGIN (?:[A-Z0-9 ]{1,60} )?PRIVATE KEY-----|:\/\/[^\s\/:@?#]+:[^\s\/@?#]+@|\bsk-(?=[A-Za-z0-9_-]{0,255}[0-9])[A-Za-z0-9_-]{20,}|AIza[A-Za-z0-9_-]{35}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,}|glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36,}|hf_[A-Za-z0-9]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b|LTAI[A-Za-z0-9]{12,20}\b|AKID[A-Za-z0-9]{28,36}\b|xox[abprs]-[A-Za-z0-9-]{10,}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{24,}|eyJ[\w-]{5,2048}\.eyJ[\w-]{5,}\.[\w-]+/g;
}

export function needsMask(text: string): boolean {
  return displayPattern().test(text);
}

export function displayPieces(text: string): DisplayPiece[] {
  const parts: DisplayPiece[] = [];
  const pattern: RegExp = displayPattern();
  let from: number = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  while (match !== null) {
    const value: string = match[0];
    let start: number = match.index;
    let end: number = pattern.lastIndex;
    let keep: number = 8;
    if (value.startsWith('://')) {
      const colon = value.indexOf(':', 3);
      // A token used as a URL username would otherwise be consumed by this
      // match before the prefix branch sees it. Hide the full userinfo then.
      start += needsMask(value.slice(3, colon)) ? 3 : colon + 1;
      end--;
      keep = 0;
    } else if (value.startsWith('-----BEGIN ')) {
      const terminator: string = value.replace('BEGIN', 'END');
      const close: number = text.indexOf(terminator, end);
      end = close < 0 ? text.length : close + terminator.length;
      pattern.lastIndex = end;
      keep = 0;
    }
    if (start > from) {
      parts.push({ text: text.substring(from, start), hidden: false, start: from, end: start });
    }
    const masked: string = text.substring(start, start + keep) +
      text.substring(start + keep, end).replace(/[^\r\n]/g, '*');
    parts.push({ text: masked, hidden: true, start: start, end: end });
    from = end;
    match = pattern.exec(text);
  }
  if (from < text.length) {
    parts.push({ text: text.substring(from), hidden: false, start: from, end: text.length });
  }
  return parts;
}

export function maskedDisplay(text: string): string {
  if (!needsMask(text)) { return text; }
  return displayPieces(text).map((piece: DisplayPiece): string => piece.text).join('');
}
