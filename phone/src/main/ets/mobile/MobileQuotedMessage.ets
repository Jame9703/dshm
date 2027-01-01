/** Literal WebUI message-quote spans. The original Markdown stays on the message. */
import { officeCaption } from './MobileRevealModel';
import { MobileReferenceText } from './MobileReferenceText';
import type { MessageAttachment } from 'appstate';
import { Light } from './MobileTheme';

interface QuoteRun {
  offset: number;
  text: string;
  quote: boolean;
}

export function hasMessageQuote(value: string): boolean {
  return value.indexOf('>') >= 0 && /^ {0,3}>[^\r\n]*[^\s]/m.test(value);
}

export function messageQuoteRuns(text: string): QuoteRun[] {
  const runs: QuoteRun[] = [];
  const pattern = /^(?:\[文档引用\] \/[^\r\n]{1,4096}\.(?:docx?|xlsx|pptx?)#[^\r\n]{1,300}\r?\n)? {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gim;
  let start = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    const content = match[0].replace(/\r\n?/g, '\n').replace(/^ {0,3}>[ \t]?/gm, '');
    if (content.trim().length > 0) {
      // Bound the number of ArkUI children for long logs. Keep any overflow literal.
      if (runs.length >= 96) { break; }
      const before = text.slice(start, match.index).replace(/(?:\r?\n){1,2}$/, '');
      if (before) { runs.push({ offset: start, text: before, quote: false }); }
      runs.push({ offset: match.index, text: content, quote: true });
      start = pattern.lastIndex;
      for (let n = 0; n < 2; n++) {
        if (text.startsWith('\r\n', start)) { start += 2; }
        else if (text[start] === '\n' || text[start] === '\r') { start++; }
        else { break; }
      }
    }
    match = pattern.exec(text);
  }
  if (start < text.length) { runs.push({ offset: start, text: text.slice(start), quote: false }); }
  return runs;
}

// Only fold exact import receipts at the very end, matched to actual attachments.
// Keep the raw body unchanged for copy, resend and the model.
export function importSuffixStart(text: string, files: MessageAttachment[],
  receipt: (index: number, name: string) => string): number {
  let end = text.length;
  for (let i = files.length - 1; i >= 0 && end > 0; i--) {
    const start = text.lastIndexOf('\n', end - 1) + 1;
    if (end - start > 300) { break; }
    const line = text.slice(start, end);
    const match = /DSHM-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(docx?|pptx?|xlsx)/i.exec(line);
    if (!match) { break; }
    if (files[i].kind === 'file' && files[i].name.toLowerCase().endsWith('.' + match[1].toLowerCase()) &&
      line === receipt(i + 1, match[0])) {
      end = Math.max(0, start - 1);
    }
  }
  return end;
}

@Component
export struct MobileImportedMessage {
  @Prop text: string = '';
  @Prop family: string = '';
  @Prop bodySize: number = 15;
  @Prop dark: boolean = false;
  @Prop split: number = 0;
  @State private expanded: boolean = false;

  build() {
    Column({ space: 6 }) {
      if (this.split > 0) {
        Text(this.text.substring(0, this.split))
          .fontFamily(this.family).fontSize(this.bodySize).lineHeight(this.bodySize + 7)
          .fontColor(this.dark ? '#F2F2F2' : '#1E2025')
      }
      if (this.split < this.text.length) {
        Row({ space: 4 }) {
          Text($r('app.string.mobile_import_receipt')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_SECONDARY])
            .rotate({ angle: this.expanded ? 90 : 0 })
        }.height(30).accessibilityGroup(true).accessibilitySelected(this.expanded)
        .onClick((): void => { this.expanded = !this.expanded; })
        if (this.expanded) {
          Text(this.text.substring(this.split).trim()).fontSize(13).lineHeight(19)
            .fontColor(Light.TEXT_SECONDARY).copyOption(CopyOptions.LocalDevice)
        }
      }
    }.alignItems(HorizontalAlign.Start)
  }
}

@Component
export struct MobileQuotedMessage {
  @Prop text: string = '';
  @Prop labels: string[] = [];
  @Prop family: string = '';
  @Prop bodySize: number = 15;
  @Prop dark: boolean = false;
  open: (body: string) => void = (_body: string): void => {};

  build() {
    Column({ space: 8 }) {
      ForEach(messageQuoteRuns(this.text), (run: QuoteRun) => {
        if (run.quote) {
          Row({ space: 7 }) {
            SymbolGlyph($r('sys.symbol.quote')).fontSize(14).fontColor([Light.ACCENT])
            Text(officeCaption(run.text).trim().replace(/\s+/g, ' ')).fontFamily(this.family)
              .fontSize(Math.max(12, this.bodySize - 1)).fontColor(Light.TEXT_SECONDARY)
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
          }.width('100%').padding({ left: 10, right: 8, top: 8, bottom: 8 })
          .borderRadius(12).backgroundColor(Light.PRESS_BG)
          .accessibilityGroup(true).accessibilityDescription($r('app.string.mobile_quote_view'))
          .onClick((): void => { this.open(run.text); })
        } else if (this.labels.length > 0) {
          MobileReferenceText({ text: run.text, labels: this.labels, family: this.family,
            bodySize: this.bodySize, dark: this.dark })
        } else {
          Text(run.text).fontFamily(this.family).fontSize(this.bodySize).lineHeight(this.bodySize + 7)
            .fontColor(this.dark ? '#F2F2F2' : '#1E2025')
        }
      }, (run: QuoteRun): string => String(run.offset))
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}
