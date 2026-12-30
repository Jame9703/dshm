import { pathMentions } from './MobilePathMention';
import type { PathMention } from './MobilePathMention';
import { splitMobileReferenceText, mobileReferenceRunKey } from './MobileReferenceText';

interface PathTextRun {
  text: string;
  style: string;
  path: string;
}

// Keep the original spelling and font metrics so verification cannot reflow history.
@Component
export struct MobilePathText {
  @Prop @Watch('reset') text: string = '';
  @Prop @Watch('reset') labels: string[] = [];
  @Prop @Watch('reset') root: string = '';
  @Prop @Watch('reset') owner: string = '';
  @Prop family: string = '';
  @Prop bodySize: number = 15;
  @Prop dark: boolean = false;
  check: (path: string, folder: boolean) => Promise<boolean> =
    async (_path: string, _folder: boolean): Promise<boolean> => false;
  open: (path: string) => void = (_path: string): void => {};
  @State private hits: PathMention[] = [];
  private visible: boolean = false;
  private ticket: number = 0;

  aboutToDisappear(): void {
    this.visible = false;
    this.ticket++;
  }

  private reset(): void {
    this.ticket++;
    this.hits = [];
    if (this.visible) { this.verify().catch((_err: Object): void => {}); }
  }

  private async verify(): Promise<void> {
    const ticket = ++this.ticket;
    const hits: PathMention[] = [];
    const candidates = pathMentions(this.text, this.root, this.labels);
    for (const candidate of candidates) {
      if (!this.visible || ticket !== this.ticket) { return; }
      if (await this.check(candidate.path, candidate.folder)) { hits.push(candidate); }
    }
    if (this.visible && ticket === this.ticket) { this.hits = hits; }
  }

  private appendText(parts: PathTextRun[], text: string): void {
    if (!text) { return; }
    for (const run of splitMobileReferenceText(text, this.labels)) {
      parts.push({ text: run.text, path: '', style: run.reference ? 'session' : '' });
    }
  }

  private runs(): PathTextRun[] {
    const parts: PathTextRun[] = [];
    let start = 0;
    for (const hit of this.hits) {
      this.appendText(parts, this.text.slice(start, hit.start));
      parts.push({ text: this.text.slice(hit.start, hit.end), path: hit.path, style: hit.folder ? 'folder' : 'file' });
      start = hit.end;
    }
    this.appendText(parts, this.text.slice(start));
    return parts;
  }

  build() {
    Text() {
      ForEach(this.runs(), (run: PathTextRun) => {
        if (run.style === 'file') {
          Span(run.text)
            .fontColor(this.dark ? '#A8C7FF' : '#1E46BE')
            .textBackgroundStyle({ color: this.dark ? '#39445C' : '#DCE6FA', radius: 6 })
            .onClick((): void => {
              if (this.visible && this.hits.some((item: PathMention): boolean => !item.folder && item.path === run.path)) {
                this.open(run.path);
              }
            })
        } else if (run.style) {
          Span(run.text)
            .fontColor(this.dark ? '#A8C7FF' : '#1E46BE')
            .textBackgroundStyle({ color: this.dark ? '#39445C' : '#DCE6FA', radius: 6 })
        } else {
          Span(run.text)
        }
      }, (run: PathTextRun, index: number): string => run.style + mobileReferenceRunKey({ text: run.text, reference: !!run.style }, index))
    }
    .fontFamily(this.family)
    .fontSize(this.bodySize)
    .lineHeight(this.bodySize + 7)
    .fontColor(this.dark ? '#F2F2F2' : '#1E2025')
    .copyOption(CopyOptions.LocalDevice)
    .onVisibleAreaChange([0], (visible: boolean, ratio: number): void => {
      this.visible = visible && ratio > 0;
      if (this.visible) { this.verify().catch((_err: Object): void => {}); }
      else { this.ticket++; }
    })
  }
}
