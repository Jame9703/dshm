/**
 * One session-scoped terminal. Only a manually allocated shell is ours to close. Retain and attach belong to a
 * single physical connection. Never replay a write after a lost response.
 */
import type { CommandRun } from './MobileAnsi';
import { maskedDisplay } from './MobileSecretDisplay';
import { AnsiStyle } from './MobileAnsi';
import { util } from '@kit.ArkTS';
import { SessionHub } from 'appstate';
import { Connection, getBoolean, getNumber, getRecord, getString, randomUuid } from 'connection';
import type { DuplexStream, RpcResult, StreamSink } from 'connection';
import { buildArgs } from 'dshcompat';
import { KEY_ACTIVE_HOST_ID } from 'platform';
import { terminalCleanup } from './MobileTerminalCleanup';

export interface MobileTerminalShell {
  name: string;
  path: string;
}

const TERMINAL_BUNDLE: string = '@deepseek-ai/dsh-experimental-terminal-bundle';

export interface AgentShell {
  id: string;
  title: string;
  control: string;
  sandboxMode?: string;
}

function validSandboxMode(value: string | undefined): string {
  return value === 'read-only' || value === 'workspace-write' || value === 'danger-full-access' ? value : '';
}

/** Passive roster only. Attaching to a terminal may displace another window's input stream. */
export class AgentTerminalSource {
  private readonly hub: SessionHub = SessionHub.shared();

  watch(session: string, update: (items: AgentShell[]) => void): (() => void) | undefined {
    if (!session || this.hub.snapshot().selectedSessionId !== session) { return undefined; }
    const params: Record<string, Object> = { 'sessionId': session };
    const args = buildArgs('terminal/watch', params);
    if (!args) { return undefined; }
    const sink: StreamSink = {
      onItem: (value: Object): void => {
        if (!Array.isArray(value)) { update([]); return; }
        const list: AgentShell[] = [];
        const rows: Object[] = value;
        for (const row of rows) {
          const id = getString(row, 'id') ?? '';
          const control = getString(row, 'control') ?? '';
          if (!id || id.length > 256 || /[\s\x00-\x1f\x7f]/.test(id) || getString(row, 'origin') !== 'agent' ||
            getString(row, 'state') !== 'running' || (control !== 'agent' && control !== 'user') ||
            list.some((item: AgentShell): boolean => item.id === id)) { continue; }
          const title = (getString(row, 'title') ?? '').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim();
          const shell: AgentShell = { id: id, title: title.slice(0, 120), control: control };
          const sandboxMode: string = validSandboxMode(getString(row, 'sandboxMode'));
          if (sandboxMode) { shell.sandboxMode = sandboxMode; }
          list.push(shell);
        }
        update(list);
      },
      onError: (_code: string, _message: string): void => { update([]); },
      onEnd: (): void => { update([]); }
    };
    return this.hub.terminalConnection().openStream('terminal/watch', args, sink);
  }

  // Validate the receipt against the current roster without attaching a stream.
  async hasAgent(session: string, id: string): Promise<boolean> {
    let stop: () => void = (): void => {};
    let timeout = -1;
    try {
      return await new Promise<boolean>((resolve) => {
        timeout = setTimeout((): void => { resolve(false); }, 5000);
        const release = this.watch(session, (items: AgentShell[]): void => {
          resolve(items.some((item: AgentShell): boolean => item.id === id));
        });
        if (release) stop = release;
        else resolve(false);
      });
    } catch (_err) {
      return false;
    } finally {
      if (timeout >= 0) clearTimeout(timeout);
      stop();
    }
  }

  async bundle(enable?: boolean): Promise<string> {
    if (AppStorage.get<string>(KEY_ACTIVE_HOST_ID) || !this.hub.snapshot().connected) { return ''; }
    const method = enable === undefined ? 'pluginManager/listBundles' : 'pluginManager/setBundleEnabled';
    const options: Record<string, Object> = { 'names': [TERMINAL_BUNDLE] };
    const params: Record<string, Object> = enable === undefined ? { 'options': options } :
      { 'name': TERMINAL_BUNDLE, 'enabled': enable };
    const args = buildArgs(method, params);
    if (!args) { return ''; }
    const response = await this.hub.terminalConnection().call(method, args, { timeoutMs: 30000, allowAuthRetry: false });
    if (!response.ok) { return ''; }
    if (enable !== undefined) {
      if (getString(response.value, 'target') !== TERMINAL_BUNDLE ||
        getBoolean(response.value, 'enabled') !== enable) { return ''; }
      return getString(response.value, 'application') ?? '';
    }
    if (!Array.isArray(response.value)) { return ''; }
    const rows: Object[] = response.value;
    for (const row of rows) {
      if (getString(row, 'name') !== TERMINAL_BUNDLE || getBoolean(row, 'official') !== true ||
        getString(row, 'availability') === 'missing' || getString(row, 'readOnlyReason')) { continue; }
      const enabled = getBoolean(row, 'enabled');
      if (enabled !== undefined) { return enabled ? 'on' : 'off'; }
    }
    return '';
  }
}

const OUTPUT_LIMIT: number = 24576;
const UNCERTAIN_LIMIT: number = 32;
const SCROLLBACK_CHAR_LIMIT: number = 131072;
const SCROLLBACK_LINE_LIMIT: number = 3000;
const INPUT_LIMIT: number = 4096;
const HISTORY_LIMIT: number = 20;

interface TerminalViewport {
  cols: number;
  rows: number;
}

interface TerminalInk {
  href?: string;
  start: number;
  color: number;
  bold: boolean;
}

/** Keep only style boundaries; split OSC/control strings never enter text or the clipboard. */
class MobileTerminalOutput {
  text: string = '';
  screenVersion: number = 0;
  private alternate?: MobileTerminalOutput;
  private savedRow: number = 0;
  private savedColumn: number = 0;
  private savedColor: number = 0;
  private savedBold: boolean = false;
  private escape: number = 0;
  private osc: boolean = false;
  private href: string = '';
  private cursor: number = -1;
  private up: number = 0;
  private columns: number = 80;
  private pendingHigh: string = '';
  private style: AnsiStyle = new AnsiStyle();
  private params: string = '';
  private ink: TerminalInk[] = [];
  private dirty: boolean = false;
  private cached: CommandRun[] | undefined = undefined;
  private visibleText: string | undefined = undefined;
  private charLimit: number = OUTPUT_LIMIT;
  private scrollback: number = -1;
  private screenRows: number = 0;
  // Absolute last offsets: a hard break points at LF, a soft one at the preceding unit.
  private breaks: number[] = [];
  private soft: boolean[] = [];
  private tailWidth: number = 0;
  private breakHead: number = 0;
  private base: number = 0;
  // xterm input modes owned by the terminal (not the screen): DECCKM, bracketed paste, mouse reporting.
  appCursor: boolean = false;
  bracketedPaste: boolean = false;
  mouseMode: string = '';
  mouseSgr: boolean = false;

  constructor(scrollback: number = -1, rows: number = 0) {
    if (Number.isSafeInteger(scrollback) && scrollback >= 0) {
      this.scrollback = scrollback;
      this.charLimit = SCROLLBACK_CHAR_LIMIT;
    }
    if (Number.isSafeInteger(rows) && rows >= 1) { this.screenRows = rows; }
  }

  setRows(rows: number): void {
    this.alternate?.setRows(rows);
    if (!Number.isSafeInteger(rows) || rows < 1 || rows === this.screenRows) { return; }
    this.screenRows = rows;
    this.up = Math.min(this.up, this.viewportRows() - 1);
    if (this.scrollback >= 0) {
      this.cached = undefined;
      this.trim();
    }
  }

  private trim(drop: number = 0): void {
    const text: string = this.text;
    let shift: number = Math.max(drop, text.length - this.charLimit);
    if (this.scrollback >= 0 && this.screenRows > 0) {
      // The final (possibly empty) cursor line also occupies a screen row.
      const limit: number = Math.min(SCROLLBACK_LINE_LIMIT, this.scrollback + Math.max(1, this.screenRows));
      const lastDropped: number = this.breaks.length - limit;
      if (lastDropped >= this.breakHead) {
        shift = Math.max(shift, this.breaks[lastDropped] + 1 - this.base);
      }
    }
    if (shift <= 0) { return; }
    const head: number = text.charCodeAt(shift);
    if (head >= 0xdc00 && head <= 0xdfff) { shift++; }
    this.cached = undefined;
    const active = this.breaks.length - this.up;
    const lineStart = this.rowStart(active);
    if (this.cursor >= 0 && shift > lineStart) {
      this.cursor = Math.max(0, this.cursor - this.endColumn(text.slice(lineStart, shift), 0, 0));
    }
    if (shift > this.rowStart(this.breaks.length)) this.tailWidth = -1;
    this.base += shift;
    while (this.breakHead < this.breaks.length && this.breaks[this.breakHead] < this.base) {
      this.breakHead++;
      if (this.savedRow > 0) this.savedRow--;
    }
    this.up = Math.min(this.up, this.breaks.length - this.breakHead);
    if (this.breakHead > 1024) {
      this.breaks.splice(0, this.breakHead);
      this.soft.splice(0, this.breakHead);
      this.breakHead = 0;
    }
    while (this.ink.length > 1 && this.ink[1].start <= shift) { this.ink.shift(); }
    for (const boundary of this.ink) { boundary.start = Math.max(0, boundary.start - shift); }
    this.visibleText = undefined;
    if (text.charAt(shift - 1) === '\n') {
      this.text = text.slice(shift);
    } else {
      // Mask a partially retained row before cutting off a possible secret prefix.
      const start = text.lastIndexOf('\n', shift - 1) + 1;
      const newline = text.indexOf('\n', shift);
      const end = newline < 0 ? text.length : newline;
      this.text = maskedDisplay(text.slice(start, end)).slice(shift - start) + text.slice(end);
    }
  }

  private mark(at: number): void {
    this.dirty = false;
    while (this.ink.length && this.ink[this.ink.length - 1].start >= at) { this.ink.pop(); }
    const last = this.ink[this.ink.length - 1];
    if ((last?.color ?? 0) === this.style.color && (last?.bold ?? false) === this.style.bold &&
      (last?.href ?? '') === this.href) { return; }
    // Bound both retained metadata and the number of ArkUI spans on very colorful logs.
    if (this.ink.length >= 192) { this.ink.splice(0, 64); }
    this.ink.push({ start: at, href: this.href, color: this.style.color, bold: this.style.bold });
  }

  // Scan the combined text before splitting at ANSI style boundaries. Search,
  // selection and styled rendering all share the same offsets and masked text.
  display(): string {
    if (this.alternate) return this.alternate.display();
    if (this.visibleText === undefined) { this.visibleText = maskedDisplay(this.text); }
    return this.visibleText;
  }

  runs(): CommandRun[] {
    if (this.alternate) return this.alternate.runs();
    if (this.cached !== undefined) { return this.cached; }
    const text = this.display();
    const runs: CommandRun[] = [];
    let start = 0;
    let href = '';
    let color = 0;
    let bold = false;
    for (const boundary of this.ink) {
      if (boundary.start >= text.length) { break; }
      if (boundary.start > start) {
        runs.push({ text: text.slice(start, boundary.start), href: href, color: color, bold: bold });
      }
      start = boundary.start;
      href = boundary.href ?? '';
      color = boundary.color;
      bold = boundary.bold;
    }
    if (start < text.length && (start || color || bold || href)) {
      runs.push({ text: text.slice(start), href: href, color: color, bold: bold });
    }
    this.cached = runs;
    return runs;
  }

  setColumns(columns: number): void {
    this.alternate?.setColumns(columns);
    if (!Number.isSafeInteger(columns) || columns < 2) return;
    const width = Math.min(4096, columns);
    if (width === this.columns) return;
    this.columns = width;
    if (!this.text.length) return;
    // Preserve the cursor's cell offset within its logical line when the grid changes.
    const active = this.breaks.length - this.up;
    let first = active;
    while (first > this.breakHead && this.soft[first - 1]) first--;
    const start = this.rowStart(first);
    let offset = this.cursor;
    if (offset >= 0) {
      for (let i = first; i < active; i++) {
        offset += this.endColumn(this.text.slice(this.rowStart(i), this.rowEnd(i, this.text.length)), 0, 0);
      }
    }
    if (offset >= 0) this.cursor = Math.min(offset, width);
    this.breaks = [];
    this.soft = [];
    this.breakHead = 0;
    let pos = 0;
    let target = 0;
    let column = 0;
    for (let i = 0; i < this.text.length; i++) {
      if (i === start) target = this.breaks.length;
      const cp = this.text.codePointAt(i) ?? 0;
      if (cp === 10) {
        this.addBreak(i, false);
        column = 0;
        pos = 0;
        continue;
      }
      let size = this.cellWidth(cp, column);
      if (column + size > width) {
        this.addBreak(i, true);
        if (offset >= 0 && target === this.breaks.length - 1 && i > start && offset >= pos) {
          target++;
          this.cursor = Math.min(width, offset - pos);
        }
        column = 0;
        size = this.cellWidth(cp, column);
      }
      column += size;
      pos += size;
      if (cp > 0xffff) i++;
    }
    if (start === this.text.length) target = this.breaks.length;
    this.tailWidth = column;
    this.up = offset < 0 ? 0 : Math.min(this.viewportRows() - 1, this.breaks.length - target);
    this.trim();
  }

  // All indexes refer to the unbroken UTF-16 transcript. Soft rows occupy no
  // separator in it, so find, copy and quote can span a wrap without extra LF.
  private addBreak(next: number, soft: boolean): void {
    this.breaks.push(this.base + next - (soft ? 1 : 0));
    this.soft.push(soft);
  }

  private hardBreak(text: string, index: number): string {
    if (index < this.breakHead || !this.soft[index]) return text;
    const end = this.rowEnd(index, text.length);
    const safe = maskedDisplay(text);
    this.spliceInk(end, end, 1, true);
    this.soft[index] = false;
    this.shiftBreaks(index, 1);
    return safe.slice(0, end) + '\n' + safe.slice(end);
  }

  private wrap(text: string): string {
    if (this.up === 0) {
      this.addBreak(text.length, true);
      this.cursor = -1;
      this.tailWidth = 0;
      return text;
    }
    const index = this.breaks.length - this.up;
    if (!this.soft[index]) {
      const end = this.rowEnd(index, text.length);
      this.spliceInk(end, end + 1, 0, true);
      text = text.slice(0, end) + text.slice(end + 1);
      this.soft[index] = true;
      this.shiftBreaks(index, -1);
    }
    this.up--;
    this.cursor = 0;
    return text;
  }

  private writeRun(text: string, run: string): string {
    let column = this.columnAtCursor(text);
    let start = 0;
    for (let i = 0; i < run.length; i++) {
      const cp = run.codePointAt(i) ?? 0;
      let size = this.cellWidth(cp, column);
      if (column + size > this.columns) {
        if (i > start) text = this.writePart(text, run.slice(start, i), column);
        // A double-cell glyph cannot occupy just the last cell.
        if (column < this.columns && this.cursor >= 0) text = this.overwrite(text, '', 0);
        text = this.wrap(text);
        column = 0;
        start = i;
        size = this.cellWidth(cp, 0);
      }
      column += size;
      if (cp > 0xffff) i++;
    }
    return this.writePart(text, run.slice(start), column);
  }

  private writePart(text: string, run: string, end: number): string {
    if (this.cursor >= 0) return this.overwrite(text, run);
    if (this.dirty) this.mark(text.length);
    this.tailWidth = end;
    return text + run;
  }

  // xterm's default Unicode 6 profile treats most emoji as one cell and CJK as two.
  private cellWidth(cp: number, column: number): number {
    if (cp === 9) return Math.max(0, Math.min(this.columns - 1 - column, 8 - column % 8));
    if (cp < 0x0300) return 1;
    if ((cp <= 0x036f) || (cp >= 0x1ab0 && cp <= 0x1aff) || (cp >= 0x1dc0 && cp <= 0x1dff) ||
      (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) ||
      (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe20 && cp <= 0xfe2f)) return 0;
    return (cp >= 0x1100 && cp <= 0x115f) || cp === 0x2329 || cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x20000 && cp < 0x40000) ? 2 : 1;
  }

  private endColumn(text: string, start: number, column: number): number {
    for (let i = start; i < text.length; i++) {
      const cp = text.codePointAt(i) ?? 0;
      if (cp > 0xffff) i++;
      column += this.cellWidth(cp, column);
    }
    return column;
  }

  // Only the visible logical rows are addressable. Older scrollback must
  // survive a redraw, including when a long line has been clipped at the head.
  private viewportRows(): number {
    return this.screenRows > 0 ? Math.min(SCROLLBACK_LINE_LIMIT, this.screenRows) : 24;
  }

  private firstRow(): number {
    return Math.max(this.breakHead, this.breaks.length + 1 - this.viewportRows());
  }

  private rowStart(index: number): number {
    return index <= this.breakHead ? 0 : this.breaks[index - 1] + 1 - this.base;
  }

  private rowEnd(index: number, length: number): number {
    return index < this.breaks.length ? this.breaks[index] - this.base + (this.soft[index] ? 1 : 0) : length;
  }

  private columnAtCursor(text: string): number {
    if (this.cursor >= 0) return this.cursor;
    if (this.tailWidth < 0) this.tailWidth = this.endColumn(text, this.rowStart(this.breaks.length), 0);
    return this.tailWidth;
  }

  private position(text: string, command: string, amount: number, column: number): string {
    const top = this.firstRow();
    const row = this.breaks.length - this.up;
    let next = top + amount - 1;
    let x = column - 1;
    if (command === 'A' || command === 'F') next = row - amount;
    if (command === 'B' || command === 'E') next = row + amount;
    if (command === 'A' || command === 'B' || command === 'd') x = this.columnAtCursor(text);
    this.cursor = Math.min(this.columns - 1, x);
    next = Math.max(top, Math.min(top + this.viewportRows() - 1, next));
    const missing = next - this.breaks.length;
    if (missing > 0) {
      if (this.dirty) this.mark(text.length);
      for (let i = 0; i < missing; i++) this.addBreak(text.length + i, false);
      this.tailWidth = 0;
      text += '\n'.repeat(missing);
    }
    this.up = this.breaks.length - next;
    return text;
  }

  // Blank a range of complete rows without moving the rows below the cursor.
  private blankRows(text: string, first: number, last: number): string {
    if (last < first) return text;
    const start = this.rowStart(first);
    const end = this.rowEnd(last, text.length);
    const size = last - first;
    if (end === start && !size) return text;
    this.spliceInk(start, end, size, end < text.length);
    for (let i = first; i < last; i++) {
      this.breaks[i] = this.base + start + i - first;
      this.soft[i] = false;
    }
    if (last === this.breaks.length) this.tailWidth = 0;
    this.shiftBreaks(last, size - (end - start));
    return text.slice(0, start) + '\n'.repeat(size) + text.slice(end);
  }

  private eraseDisplay(text: string, mode: number): string {
    const top = this.firstRow();
    if (mode === 3) {
      this.text = text;
      this.trim(this.rowStart(top));
      return this.text;
    }
    const row = this.breaks.length - this.up;
    this.cursor = this.columnAtCursor(text);
    if (mode === 2) return this.blankRows(text, top, this.breaks.length);
    text = this.overwrite(text, '', mode);
    return mode === 1 ? this.blankRows(text, top, row - 1) :
      this.blankRows(text, row + 1, this.breaks.length);
  }

  private shiftBreaks(from: number, delta: number): void {
    if (delta === 0) return;
    for (let i = from; i < this.breaks.length; i++) this.breaks[i] += delta;
  }

  private move(text: string, command: string, count: number): void {
    if (command === 'G') {
      this.cursor = Math.min(count, this.columns) - 1;
      return;
    }
    if (this.cursor < 0) this.cursor = this.columnAtCursor(text);
    if (this.cursor >= this.columns) this.cursor = this.columns - 1;
    this.cursor = command === 'D' ? Math.max(0, this.cursor - count) :
      Math.min(this.columns - 1, this.cursor + count);
  }

  // Style offsets are UTF-16 offsets, not terminal columns. Retain both the
  // original style at the first untouched cell and all later boundaries.
  private spliceInk(start: number, end: number, size: number, suffix: boolean): void {
    const tail: TerminalInk[] = [];
    if (suffix) {
      let color = 0;
      let bold = false;
      let href = '';
      for (const ink of this.ink) {
        if (ink.start <= end) {
          color = ink.color;
          bold = ink.bold;
          href = ink.href ?? '';
        } else {
          tail.push({ start: ink.start - end + start + size, href: ink.href, color: ink.color, bold: ink.bold });
        }
      }
      if (color !== this.style.color || bold !== this.style.bold || href !== this.href) {
        tail.unshift({ start: start + size, href: href, color: color, bold: bold });
      }
    }
    this.mark(start);
    for (const ink of tail) this.ink.push(ink);
    if (this.ink.length > 192) this.ink.splice(0, 64);
    this.dirty = suffix;
  }

  // Only cursor edits enter this path. Normal appends and CRLF do not scan the line.
  private overwrite(text: string, value: string, erase: number = -1): string {
    const index = this.breaks.length - this.up;
    if (erase === 2) text = this.hardBreak(text, index - 1);
    const base = this.rowStart(index);
    const limit = this.rowEnd(index, text.length);
    // Redact before overwriting: removing a token prefix must never expose its suffix.
    const wrapped = this.soft[index] || (index > this.breakHead && this.soft[index - 1]);
    if (wrapped) {
      const first = base === 0 ? 0 : text.lastIndexOf('\n', base - 1) + 1;
      const after = text.indexOf('\n', limit);
      const last = after < 0 ? text.length : after;
      text = text.slice(0, first) + maskedDisplay(text.slice(first, last)) + text.slice(last);
    }
    const row = wrapped ? text.slice(base, limit) : maskedDisplay(text.slice(base, limit));
    if (this.cursor < 0) {
      if (erase === 0) return text;
      this.cursor = this.endColumn(row, 0, 0);
    }
    const left = erase > 0 ? 0 : this.cursor;
    const right = erase < 0 ? this.endColumn(value, 0, left) :
      erase === 1 ? this.cursor + 1 : Number.MAX_SAFE_INTEGER;
    let start = 0;
    let col = 0;
    while (start < row.length) {
      const cp = row.codePointAt(start) ?? 0;
      const width = this.cellWidth(cp, col);
      if (col + width > left) break;
      start += cp > 0xffff ? 2 : 1;
      col += width;
    }
    // A write into half a wide glyph clears the other half to a space.
    const prefix = left - col;
    let end = start;
    if (erase === 0 || erase === 2) {
      end = row.length;
    } else {
      while (end < row.length) {
        const cp = row.codePointAt(end) ?? 0;
        const width = this.cellWidth(cp, col);
        if (col >= right && width > 0) break;
        col += width;
        end += cp > 0xffff ? 2 : 1;
      }
    }
    const suffix = end < row.length;
    let replacement = '';
    if (erase < 0) {
      replacement = ' '.repeat(prefix) + value + ' '.repeat(Math.max(0, col - right));
      this.cursor = suffix || col > right || this.up > 0 ? right : -1;
    } else if (erase === 1 && suffix) {
      replacement = ' '.repeat(col);
    }
    this.spliceInk(base + start, base + end, replacement.length, suffix || this.up > 0);
    this.shiftBreaks(index, replacement.length - (end - start));
    if (this.up === 0) this.tailWidth = this.cursor < 0 ? right : -1;
    const result = text.slice(0, base) + row.slice(0, start) + replacement + row.slice(end) + text.slice(limit);
    // A double-cell glyph wraps with one unused cell on the preceding row.
    // Once edited to a narrow character, ArkUI would otherwise pull it back.
    if (start === 0 && index > this.breakHead && this.soft[index - 1] && replacement.length &&
      this.cellWidth(replacement.codePointAt(0) ?? 0, 0) === 1) {
      const previous = text.slice(this.rowStart(index - 1), base);
      if (this.endColumn(previous, 0, 0) === this.columns - 1) {
        this.spliceInk(base, base, 1, true);
        this.shiftBreaks(index - 1, 1);
        return result.slice(0, base) + ' ' + result.slice(base);
      }
    }
    return result;
  }

  private cursorRow(): number {
    return this.breaks.length - this.up - this.firstRow();
  }

  private rememberCursor(text: string): void {
    this.savedRow = this.breaks.length - this.up - this.breakHead;
    this.savedColumn = this.columnAtCursor(text);
    this.savedColor = this.style.color;
    this.savedBold = this.style.bold;
  }

  private restoreCursor(text: string): string {
    this.style.color = this.savedColor;
    this.style.bold = this.savedBold;
    this.dirty = true;
    const row = this.savedRow - (this.firstRow() - this.breakHead);
    return this.position(text, 'H', Math.max(0, row) + 1, this.savedColumn + 1);
  }

  private finishFrame(text: string): void {
    this.visibleText = undefined;
    this.cached = undefined;
    this.text = text;
    this.trim();
  }

  // The parser belongs to the stream. The cursor, colors, glyphs and row
  // indexes belong to a screen. Never append alternate output to scrollback.
  private changeScreen(mode: number, enter: boolean): MobileTerminalOutput {
    if (enter && !this.alternate) {
      const alt = new MobileTerminalOutput(0, this.viewportRows());
      alt.setColumns(this.columns);
      alt.style.color = this.style.color;
      alt.style.bold = this.style.bold;
      alt.dirty = true;
      alt.text = alt.position('', 'H', this.cursorRow() + 1, this.columnAtCursor(this.text) + 1);
      this.alternate = alt;
      this.screenVersion++;
    } else if (!enter && this.alternate) {
      const alt = this.alternate;
      this.alternate = undefined;
      this.screenVersion++;
      // DECSET 1049 restores the untouched main cursor and rendition. Older
      // 47/1047 modes carry the alternate cursor and rendition back instead.
      if (mode !== 1049) {
        this.style.color = alt.style.color;
        this.style.bold = alt.style.bold;
        this.dirty = true;
        this.finishFrame(this.position(this.text, 'H', alt.cursorRow() + 1, alt.columnAtCursor(alt.text) + 1));
      }
    }
    return this.alternate ?? this;
  }

  append(chunk: string): void {
    let screen: MobileTerminalOutput = this.alternate ?? this;
    let text: string = screen.text;
    let input = this.pendingHigh + chunk;
    this.pendingHigh = '';
    const last = input.charCodeAt(input.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      this.pendingHigh = input.slice(-1);
      input = input.slice(0, -1);
    }
    for (let i = 0; i < input.length; i++) {
      const ch: string = input.charAt(i);
      const code: number = input.charCodeAt(i);
      if (this.escape === 1) {
        this.params = '';
        if (ch === '7') screen.rememberCursor(text);
        if (ch === '8') text = screen.restoreCursor(text);
        this.osc = ch === ']';
        this.escape = ch === '[' ? 2 : (ch === ']' || ch === 'P' || ch === '_' || ch === '^' ? 3 : 0);
      } else if (this.escape === 2) {
        if (code >= 64 && code <= 126) {
          if ((ch === 'h' || ch === 'l') && /^\?[0-9;]{1,47}$/.test(this.params)) {
            for (const parameter of this.params.slice(1).split(';')) {
              const mode = Number(parameter);
              if (mode === 1048) {
                if (ch === 'h') screen.rememberCursor(text);
                else text = screen.restoreCursor(text);
              } else if (mode === 47 || mode === 1047 || mode === 1049) {
                screen.finishFrame(text);
                screen = this.changeScreen(mode, ch === 'h');
                text = screen.text;
              } else if (mode === 1) {
                this.appCursor = ch === 'h';
              } else if (mode === 2004) {
                this.bracketedPaste = ch === 'h';
              } else if (mode === 1000 || mode === 1002 || mode === 1003) {
                const requested: string = mode.toString();
                if (ch === 'h') { this.mouseMode = requested; }
                else if (this.mouseMode === requested) { this.mouseMode = ''; }
              } else if (mode === 1006) {
                this.mouseSgr = ch === 'h';
              }
            }
          } else if (ch === 's' && !this.params) {
            screen.rememberCursor(text);
          } else if (ch === 'u' && !this.params) {
            text = screen.restoreCursor(text);
          } else if (ch === 'm' && screen.style.apply(this.params)) {
            screen.dirty = true;
          } else if ('ABEFd'.includes(ch) && /^\d{0,9}$/.test(this.params)) {
            text = screen.position(text, ch, Math.max(1, Number(this.params)), 1);
          } else if ((ch === 'H' || ch === 'f') && /^\d{0,9}(;\d{0,9})?$/.test(this.params)) {
            const coords = this.params.split(';');
            text = screen.position(text, ch, Math.max(1, Number(coords[0])), Math.max(1, Number(coords[1] ?? '')));
          } else if (ch === 'J' && /^\??[0123]?$/.test(this.params)) {
            text = screen.eraseDisplay(text, Number(this.params.replace('?', '')));
          } else if (ch === 'K' && /^[012]?$/.test(this.params)) {
            text = screen.overwrite(text, '', Number(this.params));
          } else if ((ch === 'G' || ch === 'C' || ch === 'D') && /^\d{0,9}$/.test(this.params)) {
            screen.move(text, ch, Math.max(1, Number(this.params)));
          }
          this.escape = 0;
        } else if (this.params.length <= 48) { this.params += ch; }
      } else if (this.escape === 3 || this.escape === 4) {
        if (code === 7 || (this.escape === 4 && ch === '\\')) {
          if (this.osc && this.params.startsWith('8;')) {
            // Never append target bytes to the transcript or expose masked credentials.
            const target = /^8;[^;\x00-\x1f]{0,128};(https?:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:[/?#][^\s\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]*)?)$/i.exec(this.params);
            const href = target ? target[1] : '';
            screen.href = href.length <= 2048 && maskedDisplay(href) === href ? href : '';
            screen.dirty = true;
          }
          this.params = '';
          this.osc = false;
          this.escape = 0;
        } else {
          if (this.osc && code !== 27) {
            if (this.params.length < 2180 && this.escape !== 4) {
              this.params += ch;
            } else {
              if (this.params.startsWith('8;')) { screen.href = ''; screen.dirty = true; }
              this.osc = false;
            }
          }
          this.escape = code === 27 ? 4 : 3;
        }
      } else if (code === 27) {
        this.escape = 1;
      } else if (ch === '\r') {
        screen.cursor = 0;
      } else if (ch === '\n') {
        if (screen.up > 0) {
          text = screen.hardBreak(text, screen.breaks.length - screen.up);
          screen.up--;
          screen.cursor = 0;
          continue;
        }
        if (screen.dirty) { screen.mark(text.length); }
        screen.addBreak(text.length, false);
        screen.tailWidth = 0;
        text += '\n';
        screen.cursor = -1;
      } else if (ch === '\b') {
        screen.move(text, 'D', 1);
      } else if (ch === '\t' || (code >= 32 && code !== 127)) {
        const start = i;
        while (i + 1 < input.length) {
          const next = input.charCodeAt(i + 1);
          if ((next < 32 && next !== 9) || next === 127) break;
          i++;
        }
        text = screen.writeRun(text, input.slice(start, i + 1));
      }
    }
    screen.finishFrame(text);
  }

  clear(): void {
    this.screenVersion++;
    this.pendingHigh = '';
    if (this.alternate) {
      this.alternate.clear();
      return;
    }
    this.savedRow = 0;
    this.savedColumn = 0;
    this.savedColor = 0;
    this.savedBold = false;
    this.cached = undefined;
    this.ink = [];
    this.href = '';
    this.style = new AnsiStyle();
    this.cursor = -1;
    this.up = 0;
    this.dirty = false;
    this.visibleText = undefined;
    this.text = '';
    this.breaks = [];
    this.soft = [];
    this.tailWidth = 0;
    this.breakHead = 0;
    this.base = 0;
  }
}

export class MobileTerminalClient {
  status: string = 'starting';
  exitCode: number | undefined = undefined;
  directory: string = '';
  writable: boolean = false;
  pending: boolean = false;
  acknowledged: number = 0;
  private readonly id: string;
  private readonly observing: boolean;
  control: string = '';
  sandboxMode: string = '';
  canReturn: boolean = false;
  returning: boolean = false;
  private readonly hub: SessionHub = SessionHub.shared();
  private readonly connection: Connection = this.hub.terminalConnection();
  private readonly revision: number = this.hub.terminalHostRevision();
  private readonly sessionId: string;
  private readonly hostId: string;
  private readonly changed: () => void;
  private output: MobileTerminalOutput = new MobileTerminalOutput();
  private scrollback: number = -1;
  private hold: (() => void) | undefined = undefined;
  private stream: DuplexStream | undefined = undefined;
  private alive: boolean = true;
  private linkEpoch: number = 0;
  private holdEpoch: number = 0;
  private retained: boolean = false;
  private established: boolean = false;
  private unconfirmed: boolean = false;
  // An attach snapshot proves the stream is live, not whether prior input ran.
  // Keep every line whose receipt was lost until that exact line is confirmed again.
  private uncertainLines: string[] = [];

  needsResendConfirmation(line: string): boolean {
    const normalized: string = line.split('\r\n').join('\n');
    for (let i: number = 0; i < this.uncertainLines.length; i++) {
      if (this.uncertainLines[i] === normalized) return true;
    }
    return false;
  }

  private rememberUncertain(line: string): void {
    if (line.length === 0) return;
    for (let i: number = 0; i < this.uncertainLines.length; i++) {
      if (this.uncertainLines[i] === line) return;
    }
    if (this.uncertainLines.length >= UNCERTAIN_LIMIT) this.uncertainLines.shift();
    this.uncertainLines.push(line);
  }

  private clearUncertain(line: string): void {
    const index: number = this.uncertainLines.indexOf(line);
    if (index >= 0) this.uncertainLines.splice(index, 1);
  }
  private owned: boolean = false;
  private renamePending: boolean = false;
  private renameToken: number = 0;
  private allocated: boolean = false;
  private inputBytes: number = INPUT_LIMIT;
  private frameBytes: number = INPUT_LIMIT * 4;
  private inputSequence: number = 0;
  private outputSequence: number = -1;
  private deadline: number = -1;
  private publishTimer: number = -1;
  private history: string[] = [];
  private historyCursor: number = -1;
  private historyDraft: string = '';
  private inflight: string = '';
  private writeSequence: number = 0;
  private resizePending: boolean = false;
  private resizeSequence: number = 0;
  private viewCols: number = 0;
  private viewRows: number = 0;
  private maxCols: number = 80;
  private maxRows: number = 24;
  private gridCols: number = 0;
  private gridRows: number = 0;
  screenSize: string = '';

  constructor(sessionId: string, hostId: string, changed: () => void, agentId: string = '') {
    this.observing = agentId.length > 0;
    this.id = agentId || randomUuid();
    this.sessionId = sessionId;
    this.hostId = hostId;
    this.changed = changed;
  }

  /** Cache the newest measured grid; the wire resize is coalesced and bounded by host limits. */
  public fitViewport(cols: number, rows: number): void {
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) { return; }
    const nextCols: number = Math.floor(cols);
    const nextRows: number = Math.floor(rows);
    if (!Number.isSafeInteger(nextCols) || !Number.isSafeInteger(nextRows) || nextCols < 2 || nextRows < 1) { return; }
    this.viewCols = nextCols;
    this.viewRows = nextRows;
    this.sendResizeIfNeeded();
  }

  private viewportTarget(): TerminalViewport | undefined {
    if (this.viewCols < 2 || this.viewRows < 1) { return undefined; }
    const cols: number = Math.min(this.viewCols, this.maxCols);
    const rows: number = Math.min(this.viewRows, this.maxRows);
    if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols < 2 || rows < 1) { return undefined; }
    const target: TerminalViewport = { cols: cols, rows: rows };
    return target;
  }

  private sendResizeIfNeeded(): void {
    if (this.observing || !this.writable || this.pending || this.returning || this.resizePending || !this.current()) { return; }
    const stream: DuplexStream | undefined = this.stream;
    if (stream === undefined) { return; }
    const target = this.viewportTarget();
    if (target === undefined || (target.cols === this.gridCols && target.rows === this.gridRows)) { return; }
    const sequence: number = this.inputSequence + 1;
    const command: Record<string, Object> = {
      'type': 'resize', 'sequence': sequence, 'cols': target.cols, 'rows': target.rows
    };
    const encoder: util.TextEncoder = new util.TextEncoder();
    if (encoder.encodeInto(JSON.stringify(command)).length > this.frameBytes) { return; }
    this.inputSequence = sequence;
    this.resizePending = true;
    this.resizeSequence = sequence;
    this.waitForReply();
    this.gridCols = target.cols;
    this.gridRows = target.rows;
    this.writeResize(stream, command, sequence).catch((_err: Object): void => {});
  }

  private async writeResize(stream: DuplexStream, command: Record<string, Object>, sequence: number): Promise<void> {
    try {
      if (await stream.send(command)) { return; }
    } catch (_err) { /* Resize is never replayed after a lost response. */ }
    if (this.stream === stream && this.resizePending && this.resizeSequence === sequence) {
      this.resizePending = false;
      this.resizeSequence = 0;
      this.interrupted();
    }
  }

  get screenVersion(): number { return this.output.screenVersion; }

  transcriptRuns(): CommandRun[] {
    return this.output.runs();
  }

  transcript(): string {
    return this.output.display();
  }

  historyCount(): number {
    return this.history.length;
  }

  browsingHistory(): boolean {
    return this.historyCursor >= 0;
  }

  historyUp(currentLine: string): string | undefined {
    if (this.history.length === 0) return undefined;
    if (this.historyCursor < 0) {
      this.historyCursor = this.history.length - 1;
      this.historyDraft = currentLine;
    } else if (this.historyCursor > 0) {
      this.historyCursor--;
    } else {
      return undefined;
    }
    return this.history[this.historyCursor];
  }

  historyDown(): string | undefined {
    if (this.historyCursor < 0) return undefined;
    if (this.historyCursor < this.history.length - 1) {
      this.historyCursor++;
      return this.history[this.historyCursor];
    }
    this.historyCursor = -1;
    const draft: string = this.historyDraft;
    this.historyDraft = '';
    return draft;
  }

  clearScreen(): void {
    this.output.clear();
    this.changed();
  }

  private resetHistoryCursor(): void {
    this.historyCursor = -1;
    this.historyDraft = '';
  }

  private remember(line: string): void {
    this.resetHistoryCursor();
    if (!line.trim()) return;
    if (this.history.length > 0 && this.history[this.history.length - 1] === line) return;
    this.history.push(line);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
  }

  private sameHost(): boolean {
    return this.revision === this.hub.terminalHostRevision() &&
      this.hostId === (AppStorage.get<string>(KEY_ACTIVE_HOST_ID) ?? '') &&
      this.connection === this.hub.terminalConnection();
  }

  matchesTerminal(id: string): boolean {
    return id.length > 0 && id === this.id && this.status !== 'closed' && this.current();
  }

  private current(): boolean {
    return this.alive && this.sessionId.length > 0 && this.sameHost() &&
      this.hub.snapshot().selectedSessionId === this.sessionId;
  }

  private clearDeadline(): void {
    if (this.deadline >= 0) {
      clearTimeout(this.deadline);
      this.deadline = -1;
    }
  }

  private waitForReply(): void {
    this.clearDeadline();
    const epoch = this.linkEpoch;
    this.deadline = setTimeout((): void => {
      if (epoch !== this.linkEpoch) { return; }
      this.deadline = -1;
      this.interrupted();
    }, 15000);
  }

  // Natural process exit is final: keep output and exit code, release transport, never close the host record here.
  private finishExited(exitCode: number | undefined): void {
    this.linkEpoch++;
    this.holdEpoch++;
    this.retained = false;
    this.clearDeadline();
    if (this.publishTimer >= 0) {
      clearTimeout(this.publishTimer);
      this.publishTimer = -1;
    }
    this.writable = false;
    this.pending = false;
    this.inflight = '';
    this.writeSequence = 0;
    this.resizePending = false;
    this.resizeSequence = 0;
    const old = this.stream;
    this.stream = undefined;
    old?.close();
    this.hold?.();
    this.hold = undefined;
    this.returning = false;
    this.exitCode = exitCode;
    this.status = 'exited';
    this.changed();
  }

  // A display stream is disposable. Keep the independent process hold until explicit close.
  private interrupted(): void {
    if (this.status === 'exited') { return; }
    if (!this.established || !this.current()) { this.fail(); return; }
    if (this.pending && this.inflight) { this.rememberUncertain(this.inflight); }
    this.unconfirmed = this.unconfirmed || this.pending;
    this.linkEpoch++;
    this.clearDeadline();
    this.writable = false;
    this.pending = false;
    this.inflight = '';
    this.writeSequence = 0;
    this.resizePending = false;
    this.resizeSequence = 0;
    this.gridCols = 0;
    this.gridRows = 0;
    if (!this.retained) {
      this.holdEpoch++;
      this.hold?.();
      this.hold = undefined;
    }
    const old = this.stream;
    this.stream = undefined;
    old?.close();
    this.status = this.unconfirmed ? 'unconfirmed' : 'disconnected';
    this.changed();
  }

  reconnect(): void {
    if (!this.established || !this.current() || this.pending || this.returning || this.renamePending ||
      (this.status !== 'ready' && this.status !== 'readonly' && this.status !== 'disconnected' &&
        this.status !== 'unconfirmed')) { return; }
    if (!this.hub.snapshot().connected) { this.interrupted(); return; }
    this.linkEpoch++;
    this.writable = false;
    this.status = 'starting';
    this.stream?.close();
    this.stream = undefined;
    this.inputSequence = 0;
    this.outputSequence = -1;
    this.writeSequence = 0;
    this.resizePending = false;
    this.resizeSequence = 0;
    this.gridCols = 0;
    this.gridRows = 0;
    this.changed();
    if (!this.current()) { return; }
    if (this.hold === undefined) { this.retain(); } else { this.attach(); }
  }

  private fail(): void {
    if (this.alive && this.status !== 'exited') {
      this.stop(this.pending ? 'uncertain' : 'failed').catch((_err: Object): void => {});
    }
  }

  private async call(method: string, body: Record<string, Object>): Promise<RpcResult | undefined> {
    const args: Object | undefined = buildArgs(method, body);
    if (args === undefined) return undefined;
    try {
      return await this.connection.call(method, args, { timeoutMs: 30000, allowAuthRetry: false });
    } catch (err) {
      return undefined;
    }
  }

  private localSh: boolean = false;

  async shells(): Promise<MobileTerminalShell[]> {
    if (!this.current() || !this.hub.snapshot().connected) return [];
    // The phone UML adapter executes each line via Bash regardless of terminal/create's argv.
    if (!this.hostId) return [{ name: 'bash', path: '/bin/bash' }, { name: 'sh', path: '/bin/sh' }];
    const result = await this.call('terminal/shells', { 'agentId': this.sessionId });
    if (!this.current() || !result?.ok || !Array.isArray(result.value)) return [];
    const shells: MobileTerminalShell[] = [];
    for (let i = 0; i < result.value.length; i++) {
      const name: string = getString(result.value[i], 'name') ?? '';
      const path: string = getString(result.value[i], 'path') ?? '';
      if (name && path && !/[\x00-\x1f\x7f]/.test(name + path) &&
        !shells.some((item: MobileTerminalShell): boolean => item.path === path)) {
        shells.push({ name: name, path: path });
      }
    }
    return shells;
  }

  async open(shellPath: string = ''): Promise<void> {
    if (!this.current() || !this.hub.snapshot().connected) {
      this.fail();
      return;
    }
    const env: RpcResult | undefined = await this.call('terminal/environment', { 'agentId': this.sessionId });
    if (!this.current() || !env?.ok || env.value === undefined) {
      this.fail();
      return;
    }
    this.directory = getString(env.value, 'cwd') ?? '';
    const maxCols: number | undefined = getNumber(env.value, 'maxCols');
    const maxRows: number | undefined = getNumber(env.value, 'maxRows');
    if (maxCols !== undefined && Number.isSafeInteger(maxCols) && maxCols >= 2) { this.maxCols = maxCols; }
    if (maxRows !== undefined && Number.isSafeInteger(maxRows) && maxRows >= 1) { this.maxRows = maxRows; }
    const scrollback: number | undefined = getNumber(env.value, 'scrollback');
    this.scrollback = scrollback !== undefined && Number.isSafeInteger(scrollback) && scrollback >= 0 ? scrollback : -1;
    this.inputBytes = Math.min(INPUT_LIMIT, getNumber(env.value, 'maxInputBytes') ?? 0);
    this.frameBytes = Math.min(this.frameBytes, getNumber(env.value, 'maxBufferedBytes') ?? 0);
    if (this.observing) {
      this.retain();
      return;
    }
    const initial = this.viewportTarget();
    const request: Record<string, Object> = {
      'id': this.id,
      'cols': initial?.cols ?? Math.min(80, this.maxCols),
      'rows': initial?.rows ?? Math.min(24, this.maxRows)
    };
    if (shellPath && this.hostId) {
      // The remote controller validates the path against its current discovery list.
      request['shellPath'] = shellPath;
    } else if (shellPath) {
      if (shellPath !== '/bin/bash' && shellPath !== '/bin/sh') { this.fail(); return; }
      this.localSh = shellPath === '/bin/sh';
    }
    // close also owns a pending allocation, even when the create reply is lost.
    this.allocated = true;
    const created: RpcResult | undefined = await this.call('terminal/create',
      { 'agentId': this.sessionId, 'request': request });
    if (!this.current() || !created?.ok || getString(created.value, 'id') !== this.id ||
      getString(created.value, 'origin') !== 'user') {
      this.fail();
      return;
    }
    this.owned = true;
    this.directory = getString(created.value, 'cwd') ?? this.directory;
    this.retain();
  }

  private retain(): void {
    const token = ++this.holdEpoch;
    const lost = (): void => {
      if (this.holdEpoch !== token) { return; }
      this.holdEpoch++;
      this.retained = false;
      const release = this.hold;
      this.hold = undefined;
      release?.();
      this.interrupted();
    };
    this.waitForReply();
    const sink: StreamSink = {
      onItem: (value: Object): void => {
        if (this.holdEpoch !== token) { return; }
        if (!this.current() || getString(value, 'type') !== 'retained') {
          this.fail();
        } else if (this.stream === undefined && this.status === 'starting') {
          this.retained = true;
          this.attach();
        }
      },
      onError: lost,
      onEnd: lost
    };
    const requestHold: Record<string, Object> = { 'sessionId': this.sessionId, 'id': this.id };
    const args: Object | undefined = buildArgs('terminal/retain', requestHold);
    if (args !== undefined) this.hold = this.connection.openStream('terminal/retain', args, sink);
    if (this.hold === undefined) lost();
  }

  private attach(): void {
    const token = ++this.linkEpoch;
    this.waitForReply();
    const lost = (): void => {
      if (token === this.linkEpoch) { this.interrupted(); }
    };
    const sink: StreamSink = {
      onItem: (value: Object): void => { if (token === this.linkEpoch) { this.receive(value); } },
      onError: lost,
      onEnd: lost
    };
    const requestAttach: Record<string, Object> = { 'agentId': this.sessionId, 'id': this.id };
    const args: Object | undefined = buildArgs('terminal/attach', requestAttach);
    if (args !== undefined) this.stream = this.connection.openDuplexStream('terminal/attach', args, sink);
    if (this.stream === undefined) lost();
  }

  private snapshotRows(info: Object | undefined): number {
    const rows: number | undefined = getNumber(info, 'rows');
    if (rows !== undefined && Number.isSafeInteger(rows) && rows >= 1) { return rows; }
    return Math.min(24, this.maxRows);
  }

  private receive(value: Object): void {
    if (!this.current()) {
      this.fail();
      return;
    }
    const type: string = getString(value, 'type') ?? '';
    const sequence: number = getNumber(value, 'sequence') ?? -1;
    if (this.outputSequence < 0 && type !== 'snapshot') {
      this.fail();
      return;
    }
    if (type === 'snapshot' || type === 'state') {
      const info: Object | undefined = getRecord(value, 'info');
      if (getString(info, 'id') !== this.id || getString(info, 'origin') !== (this.observing ? 'agent' : 'user')) {
        this.fail();
        return;
      }
      if (type === 'snapshot') {
        if (this.outputSequence >= 0 || !Number.isSafeInteger(sequence) || sequence < 0) {
          this.fail();
          return;
        }
        this.clearDeadline();
        this.resizePending = false;
        this.resizeSequence = 0;
        const windowInfo: Object | undefined = getRecord(value, 'inputWindow');
        if (windowInfo !== undefined) {
          this.frameBytes = Math.min(this.frameBytes, (getNumber(windowInfo, 'maxBytes') ?? 0)
            - (getNumber(windowInfo, 'frameOverheadBytes') ?? 0));
        }
        this.outputSequence = sequence;
        const version = this.output.screenVersion + 1;
        this.output = new MobileTerminalOutput(this.scrollback, this.snapshotRows(info));
        this.output.screenVersion = version;
        if (info) this.output.setColumns(getNumber(info, 'cols') ?? 0);
        this.output.append(getString(value, 'screen') ?? '');
        if (this.observing) {
          this.sandboxMode = validSandboxMode(getString(info, 'sandboxMode'));
        }
      }
      const state: string = getString(info, 'state') ?? '';
      if (state === 'exited') {
        const exitCode: number | undefined = getNumber(info, 'exitCode');
        this.finishExited(exitCode !== undefined && Number.isSafeInteger(exitCode) ? exitCode : undefined);
        return;
      }
      if (state !== 'running') {
        this.stop('closed').catch((_err: Object): void => {});
        return;
      }
      if (this.observing) {
        this.control = getString(info, 'control') ?? '';
        if (this.control !== 'agent' && this.control !== 'user') { this.fail(); return; }
        this.directory = getString(info, 'cwd') ?? this.directory;
        this.canReturn = this.control === 'user' && getBoolean(info, 'agentReleased') !== true;
      }
      const cols = getNumber(info, 'cols') ?? 0;
      const rows = getNumber(info, 'rows') ?? 0;
      this.output.setColumns(cols);
      if (Number.isSafeInteger(rows) && rows >= 1) { this.output.setRows(rows); }
      if (!this.observing && Number.isSafeInteger(cols) && Number.isSafeInteger(rows) && cols >= 2 && rows >= 1) {
        this.gridCols = cols;
        this.gridRows = rows;
        this.screenSize = cols.toString() + '×' + rows.toString();
      }
      this.established = true;
      this.unconfirmed = false;
      this.writable = getBoolean(value, 'writable') === true;
      this.status = this.writable ? 'ready' : 'readonly';
      if (this.writable && !this.observing) { this.sendResizeIfNeeded(); }
    } else if (type === 'output') {
      if (sequence !== this.outputSequence + 1) {
        this.interrupted();
        return;
      }
      this.outputSequence = sequence;
      this.output.append(getString(value, 'data') ?? '');
      // UML echoes individual characters. Coalesce paint updates, never the wire sequence.
      if (this.publishTimer < 0) {
        this.publishTimer = setTimeout((): void => {
          this.publishTimer = -1;
          if (this.current()) this.changed();
        }, 32);
      }
      return;
    } else if (type === 'ack') {
      if (this.resizePending && sequence === this.resizeSequence) {
        this.resizePending = false;
        this.resizeSequence = 0;
        if (!this.pending) { this.clearDeadline(); }
        if (getString(value, 'refusal') !== undefined) {
          this.writable = false;
          this.status = 'readonly';
          this.gridCols = 0;
          this.gridRows = 0;
        } else {
          this.output.setColumns(this.gridCols);
          this.output.setRows(this.gridRows);
        }
      } else if (!this.resizePending && this.pending && sequence === this.writeSequence) {
        this.clearDeadline();
        this.pending = false;
        this.writeSequence = 0;
        const sent: string = this.inflight;
        this.inflight = '';
        if (getString(value, 'refusal') !== undefined) {
          this.writable = false;
          this.status = 'readonly';
        } else {
          this.clearUncertain(sent);
          this.acknowledged++;
          if (sent.length) { this.remember(sent); }
        }
      } else {
        this.fail();
        return;
      }
      if (!this.pending && this.writable && !this.observing) { this.sendResizeIfNeeded(); }
    }
    this.changed();
  }

  async send(line: string): Promise<void> {
    if (!line.trim()) return;
    // Quote once for the outer UML Bash. Validate the entire wire frame but recall the original line.
    const command: string = this.localSh ? "/bin/sh -c '" + line.split("'").join("'\\''") + "'" : line;
    await this.writeInput(command + '\r', line);
  }

  async sendScript(script: string): Promise<void> {
    const normalized: string = script.split('\r\n').join('\n');
    if (this.hostId.length > 0 || this.observing || normalized.indexOf('\n') < 0 ||
      normalized.length > INPUT_LIMIT || /[\x00-\x09\x0b-\x1f\x7f]/.test(normalized)) {
      this.status = 'invalid';
      this.changed();
      return;
    }
    if (!normalized.trim()) return;
    let escaped: string = '';
    for (let i = 0; i < normalized.length; i++) {
      const ch: string = normalized.charAt(i);
      if (ch === '\\') {
        escaped += '\\\\';
      } else if (ch === "'") {
        escaped += "\\'";
      } else if (ch === '\n') {
        escaped += '\\n';
      } else {
        escaped += ch;
      }
    }
    const shell: string = this.localSh ? '/bin/sh' : '/bin/bash';
    // UML's outer Bash decodes ANSI-C quoting once and passes the whole script to the selected shell as one argument.
    await this.writeInput(shell + ' -c $' + "'" + escaped + "'\r", normalized, true);
  }

  // Only explicit keys can send a control byte. Never pass arbitrary input through this path.
  async sendKey(key: string): Promise<void> {
    // Local UML terminal only accepts the tty interrupt byte (real SIGINT); editing keys stay in the draft.
    if (!this.hostId && key !== 'Ctrl+C') return;
    let data = '';
    switch (key) {
      case 'Ctrl+C': data = '\x03'; break;
      case 'Esc': data = '\x1b'; break;
      case 'Tab': data = '\t'; break;
      case 'Enter': data = '\r'; break;
      case '↑': data = this.output.appCursor ? '\x1bOA' : '\x1b[A'; break;
      case '↓': data = this.output.appCursor ? '\x1bOB' : '\x1b[B'; break;
      case '→': data = this.output.appCursor ? '\x1bOC' : '\x1b[C'; break;
      case '←': data = this.output.appCursor ? '\x1bOD' : '\x1b[D'; break;
      case '⌫': data = '\x7f'; break;
      case 'Del': data = '\x1b[3~'; break;
      case 'Home': data = this.output.appCursor ? '\x1bOH' : '\x1b[H'; break;
      case 'End': data = this.output.appCursor ? '\x1bOF' : '\x1b[F'; break;
      case 'PgUp': data = '\x1b[5~'; break;
      case 'PgDn': data = '\x1b[6~'; break;
      case 'Shift+Tab': data = '\x1b[Z'; break;
      case 'Ctrl+D': data = '\x04'; break;
      case 'Ctrl+Z': data = '\x1a'; break;
      case 'Ctrl+L': data = '\x0c'; break;
      case 'Ctrl+A': data = '\x01'; break;
      case 'Ctrl+E': data = '\x05'; break;
      case 'Ctrl+U': data = '\x15'; break;
      case 'Ctrl+K': data = '\x0b'; break;
      case 'Ctrl+W': data = '\x17'; break;
      case 'Ctrl+R': data = '\x12'; break;
      case 'Ctrl+S': data = '\x13'; break;
      case 'Ctrl+Q': data = '\x11'; break;
      default: return;
    }
    await this.writeInput(data, '');
  }

  // Paste like xterm: bracket the payload only when the program enabled ?2004h; never auto-submit.
  async sendPaste(text: string): Promise<void> {
    if (!this.hostId || !this.current() || !this.writable || this.pending || this.returning) return;
    if (typeof text !== 'string' || text.length === 0) return;
    let normalized: string = '';
    for (let i: number = 0; i < text.length; i++) {
      const ch: string = text.charAt(i);
      if (ch === '\x00') continue;
      if (ch === '\r') {
        if (i + 1 < text.length && text.charAt(i + 1) === '\n') i++;
        normalized += '\n';
        continue;
      }
      normalized += ch;
    }
    if (normalized.length === 0) return;
    const payload: string = this.output.bracketedPaste ? '\x1b[200~' + normalized + '\x1b[201~' : normalized;
    await this.writeInput(payload, '');
  }

  // SGR (?1006) or legacy X10 mouse report, only while the foreground program enabled mouse tracking.
  async sendMouse(action: string, col: number, row: number, button: number = 0): Promise<void> {
    if (!this.hostId || !this.current() || !this.writable || this.pending || this.returning) return;
    const mode: string = this.output.mouseMode;
    if (!mode) return;
    if (action !== 'press' && action !== 'release' && action !== 'move' && action !== 'wheel') return;
    if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row) || col < 1 || row < 1) return;
    if (!Number.isSafeInteger(button) || button < 0 || button > 65) return;
    const wheel: boolean = button === 64 || button === 65;
    if (wheel) {
      if (action !== 'press' && action !== 'wheel') return;
    } else {
      if (action === 'wheel') return;
      if (action === 'move' && mode !== '1002' && mode !== '1003') return;
    }
    let payload: string = '';
    if (this.output.mouseSgr) {
      let code: number = button;
      if (action === 'move') code = 32 + button;
      if (action === 'release') code = button;
      payload = '\x1b[<' + code.toString() + ';' + col.toString() + ';' + row.toString() +
        (action === 'release' ? 'm' : 'M');
    } else {
      if (col > 223 || row > 223) return;
      const code: number = action === 'move' ? 32 + button : (action === 'release' ? 3 : button);
      payload = '\x1b[M' + String.fromCharCode(32 + code) + String.fromCharCode(32 + col) +
        String.fromCharCode(32 + row);
    }
    await this.writeInput(payload, '');
  }

  private async writeInput(data: string, line: string, script: boolean = false): Promise<void> {
    const stream: DuplexStream | undefined = this.stream;
    if (stream === undefined || !this.writable || this.pending || this.returning || !this.current()) return;
    const command: Record<string, Object> = {
      'type': 'write', 'sequence': this.inputSequence + 1, 'typed': true, 'data': data
    };
    const encoder: util.TextEncoder = new util.TextEncoder();
    const singleLine: RegExp = /[\x00-\x1f\x7f]/;
    if ((!script && singleLine.test(line)) || encoder.encodeInto(data).length > this.inputBytes ||
      encoder.encodeInto(JSON.stringify(command)).length > this.frameBytes) {
      this.status = 'invalid';
      this.changed();
      return;
    }
    this.inputSequence++;
    this.writeSequence = this.inputSequence;
    this.pending = true;
    this.inflight = line;
    this.status = 'ready';
    this.waitForReply();
    this.changed();
    const sequence = this.inputSequence;
    try {
      if (await stream.send(command)) { return; }
    } catch (_err) { /* No acknowledgement: never replay the write. */ }
    if (this.stream === stream && this.pending && this.inputSequence === sequence) { this.interrupted(); }
  }

  async handBack(confirmed: boolean): Promise<string> {
    if (!this.observing || !this.current() || !this.writable || !this.canReturn ||
      this.pending || this.returning || !this.hub.snapshot().connected) { return 'unavailable'; }
    this.returning = true;
    this.changed();
    const response = await this.call('terminal/handBack', {
      'agentId': this.sessionId, 'id': this.id, 'confirmed': confirmed
    });
    this.returning = false;
    if (!this.current()) { return 'unavailable'; }
    this.changed();
    return response?.ok && typeof response.value === 'string' ? response.value : 'unavailable';
  }

  private canRename(): boolean {
    // A verified Agent attachment can update metadata without owning the process or its input.
    const observed = this.observing && this.established && this.outputSequence >= 0 &&
      (this.status === 'ready' || this.status === 'readonly');
    return (this.owned || observed) && this.current() && this.hub.snapshot().connected;
  }

  async rename(value: string): Promise<boolean> {
    if (this.renamePending || !this.canRename()) return false;
    const title: string = value.trim();
    if (title.length === 0 || value.length > 120) return false;
    const token: number = ++this.renameToken;
    this.renamePending = true;
    const renamed: RpcResult | undefined = await this.call('terminal/rename', {
      'agentId': this.sessionId, 'id': this.id, 'title': title
    });
    if (token !== this.renameToken) return false;
    this.renamePending = false;
    return renamed?.ok === true && this.canRename();
  }

  private static closeConfirmed(result: RpcResult | undefined): boolean {
    if (result === undefined) { return false; }
    if (result.ok) { return true; }
    const failure = result.error;
    return failure !== undefined && failure.code === 'session/not-found';
  }

  static async retryClosures(host: string, session: string): Promise<void> {
    const hub: SessionHub = SessionHub.shared();
    const connection: Connection = hub.terminalConnection();
    const revision: number = hub.terminalHostRevision();
    const current = (): boolean => {
      const snapshot = hub.snapshot();
      return session.length > 0 &&
        (AppStorage.get<string>(KEY_ACTIVE_HOST_ID) ?? '') === host &&
        hub.terminalConnection() === connection &&
        hub.terminalHostRevision() === revision &&
        snapshot.selectedSessionId === session &&
        snapshot.connected;
    };
    if (!current()) { return; }
    await terminalCleanup.retry(host, session, async (id: string): Promise<boolean> => {
      if (!current()) { return false; }
      const params: Record<string, Object> = { 'agentId': session, 'id': id };
      const args: Object | undefined = buildArgs('terminal/close', params);
      if (args === undefined) { return false; }
      try {
        const closed: RpcResult = await connection.call('terminal/close', args,
          { timeoutMs: 30000, allowAuthRetry: false });
        return MobileTerminalClient.closeConfirmed(closed);
      } catch (_err) {
        return false;
      }
    });
  }

  async stop(result: string = 'closed'): Promise<void> {
    if (!this.alive && this.status !== 'closeFailed') return;
    this.alive = false;
    this.linkEpoch++;
    this.holdEpoch++;
    this.owned = false;
    this.renameToken++;
    this.renamePending = false;
    this.writable = false;
    this.pending = false;
    this.returning = false;
    this.exitCode = undefined;
    this.inflight = '';
    this.writeSequence = 0;
    this.resizePending = false;
    this.resizeSequence = 0;
    this.gridCols = 0;
    this.gridRows = 0;
    this.viewCols = 0;
    this.viewRows = 0;
    this.uncertainLines = [];
    this.history = [];
    this.resetHistoryCursor();
    this.clearDeadline();
    if (this.publishTimer >= 0) {
      clearTimeout(this.publishTimer);
      this.publishTimer = -1;
    }
    this.stream?.close();
    this.stream = undefined;
    this.hold?.();
    this.hold = undefined;
    if (this.allocated) {
      this.status = 'stopping';
      this.changed();
      const tracked: boolean = !this.observing;
      if (tracked) { terminalCleanup.begin(this.hostId, this.sessionId, this.id); }
      const closed: RpcResult | undefined = this.sameHost() ?
        await this.call('terminal/close', { 'agentId': this.sessionId, 'id': this.id }) : undefined;
      const done: boolean = MobileTerminalClient.closeConfirmed(closed);
      if (tracked) { terminalCleanup.finish(this.hostId, this.sessionId, this.id, done); }
      if (!done) {
        this.status = 'closeFailed';
        this.changed();
        return;
      }
      this.allocated = false;
    }
    this.status = result;
    this.changed();
  }
}
