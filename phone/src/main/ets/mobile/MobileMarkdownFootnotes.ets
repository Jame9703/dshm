// Display only. Keep the original reply for copying, sharing and subsequent streaming updates.
const SUPER_DIGITS: string = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const NOTE_LIMIT: number = 256;
const REFERENCE_LIMIT: number = 2048;

function superscript(value: number): string {
  let result = '';
  const digits: string = String(value);
  for (let i = 0; i < digits.length; i++) { result += SUPER_DIGITS[Number(digits[i])]; }
  return result;
}

class Notes {
  bodies: Map<string, string> = new Map<string, string>();
  order: string[] = [];
  numbers: Map<string, number> = new Map<string, number>();
  counts: Map<string, number> = new Map<string, number>();
  total: number = 0;
  failed: boolean = false;

  mark(id: string, raw: string): string {
    const key = id.toLowerCase();
    if (!this.bodies.has(key)) { return raw; }
    let number = this.numbers.get(key);
    if (number === undefined) {
      this.order.push(key);
      number = this.order.length;
      this.numbers.set(key, number);
    }
    this.total++;
    if (this.total > REFERENCE_LIMIT) { this.failed = true; return raw; }
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    return superscript(number);
  }
}

// Skip whole inline-code runs (including doubled backticks), image labels and link targets.
// An unfinished destination is kept verbatim through the rest of the paragraph.
function inlineNotes(source: string, notes: Notes): string {
  if (!source.includes('[^')) { return source; }
  const parts: string[] = [];
  let start = 0;
  let ticks = 0;
  let image = 0;
  let destination = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === '\\' && ticks === 0) { i++; continue; }
    if (c === '\x60') {
      let end = i + 1;
      while (end < source.length && source[end] === c) { end++; }
      const width = end - i;
      if (!ticks) { ticks = width; } else if (ticks === width) { ticks = 0; }
      i = end - 1;
      continue;
    }
    if (ticks) { continue; }
    if (destination) {
      if (c === '(') { destination++; } else if (c === ')') { destination--; }
      continue;
    }
    if (image) {
      if (c === '[') { image++; } else if (c === ']') { image--; }
      continue;
    }
    if (c === '(' && i > 0 && source[i - 1] === ']') { destination = 1; continue; }
    if (c === '!' && source[i + 1] === '[') { i++; image = 1; continue; }
    if (c !== '[' || source[i + 1] !== '^') { continue; }
    let end = i + 2;
    while (end < source.length && end - i <= 130 && source[end] !== ']' &&
      !/[\s[\\^]/.test(source[end])) { end++; }
    if (source[end] !== ']' || end <= i + 2 || end - i > 130 || source[end + 1] === '(') { continue; }
    const raw = source.slice(i, end + 1);
    parts.push(source.slice(start, i), notes.mark(raw.slice(2, -1), raw));
    if (notes.failed) { return source; }
    start = end + 1;
    i = end;
  }
  return parts.length ? parts.join('') + source.slice(start) : source;
}

// Keep fence boundaries consistent with the shared block parser. Never scan code as definitions.
function noteLines(lines: string[], notes: Notes, collect: boolean): string[] {
  const output: string[] = [];
  const paragraph: string[] = [];
  const flush = (): void => {
    if (!paragraph.length) { return; }
    const text = paragraph.join('\n');
    output.push(collect ? text : inlineNotes(text, notes));
    paragraph.length = 0;
  };
  let fence = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (fence) {
      output.push(line);
      if (trimmed.startsWith(fence) && /^(\x60+|~+)$/.test(trimmed)) { fence = ''; }
      continue;
    }
    const marker = /^(\x60{3,}|~{3,})/.exec(trimmed);
    if (marker || !trimmed || /^(?: {4}|\t)/.test(line)) {
      flush();
      if (marker) { fence = marker[0]; }
      output.push(line);
      continue;
    }
    const def = collect ? /^ {0,3}\[\^([^\s[\]\\^]{1,128})\]:[ \t]*(.*)$/.exec(line) : null;
    if (!def) { paragraph.push(line); continue; }
    const body: string[] = [def[2]];
    let last = i;
    for (let j = i + 1; j < lines.length; j++) {
      const continuation = lines[j];
      if (!continuation.trim()) { body.push(''); continue; }
      if (!/^(?: {4}|\t)/.test(continuation)) { break; }
      body.push(continuation.slice(continuation[0] === '\t' ? 1 : 4));
      last = j;
    }
    const value = body.join('\n').trimEnd();
    if (!value) { paragraph.push(line); continue; }
    flush();
    const key = def[1].toLowerCase();
    if (!notes.bodies.has(key)) {
      if (notes.bodies.size >= NOTE_LIMIT) { notes.failed = true; return []; }
      notes.bodies.set(key, value);
    }
    output.push('');
    i = last;
  }
  flush();
  // A trailing section must never be appended inside an open code fence.
  if (fence) { notes.failed = true; }
  return output;
}

export function renderMobileFootnotes(text: string): string {
  if (text.length > 262144 || !text.includes('[^') || !text.includes(']:')) { return text; }
  const notes = new Notes();
  const collected = noteLines(text.split(/\r?\n/), notes, true);
  if (notes.failed || !notes.bodies.size) { return text; }
  const body = noteLines(collected.join('\n').split('\n'), notes, false).join('\n').trimEnd();
  if (notes.failed) { return text; }
  const items: string[] = [];
  // Visiting each definition once handles cycles and discovers nested references in reading order.
  for (let i = 0; i < notes.order.length; i++) {
    const definition = notes.bodies.get(notes.order[i]) ?? '';
    const lines = noteLines(definition.split('\n'), notes, false);
    if (notes.failed) { return text; }
    items.push(String(i + 1) + '. ' + lines.join('\n'));
  }
  for (let i = 0; i < items.length; i++) {
    const count = notes.counts.get(notes.order[i]) ?? 0;
    let back = ' ↵';
    for (let n = 2; n <= count; n++) { back += ' ↵' + superscript(n); }
    items[i] += back;
  }
  return items.length ? body + '\n\n' + items.join('\n') : body;
}
