import { followSessionAddress, followSubagentAddress } from 'appstate';
import { MarkdownRenderer } from '../view/MarkdownRenderer';
import { readDesktopPlan } from './DesktopPlan';
import type { DesktopPlanDocument } from './DesktopPlan';
import type { DesktopSubagentEntry } from './DesktopSubagents';
import type { DesktopHostActions } from './DesktopHostActions';

@Component
export struct DesktopPlanPreviewPane {
  host?: DesktopHostActions;
  @Prop @Watch('loadPlan') sessionId: string = '';
  @Prop @Watch('loadPlan') child?: DesktopSubagentEntry = undefined;
  @Prop @Watch('loadPlan') document: DesktopPlanDocument | undefined = undefined;
  @Prop @Watch('loadPlan') shown: boolean = false;
  onClosePreview: () => void = (): void => {};

  @State private markdown: string = '';
  @State private loading: boolean = false;
  private loadedKey: string = '';
  private loadedHost?: DesktopHostActions;
  private revision: number = 0;

  aboutToAppear(): void { this.loadPlan(); }
  aboutToDisappear(): void { this.revision++; }

  private documentKey(): string {
    const document = this.document;
    const sessionId = this.sessionId;
    if (document === undefined || !sessionId) { return ''; }
    const child = this.child?.id === sessionId ? this.child : undefined;
    if (document.callId) {
      return JSON.stringify([sessionId, child?.parentId, child?.mode, document.callId, document.sequence,
        !!document.markdown]);
    }
    return JSON.stringify([sessionId, child?.parentId, child?.mode, document.reviewKey, document.markdown]);
  }

  private async loadPlan(): Promise<void> {
    const key = this.documentKey();
    const host = this.host;
    if (this.loadedKey === key && this.loadedHost === host) { return; }
    const revision = ++this.revision;
    this.loadedKey = '';
    this.loadedHost = undefined;
    const document = this.document;
    if (document === undefined || !key || !this.shown) { return; }
    this.loadedKey = key;
    this.loadedHost = host;
    this.loading = !document.markdown && !!document.callId && host !== undefined;
    this.markdown = document.markdown;
    if (!this.loading || host === undefined) { return; }
    const sessionId = this.sessionId;
    const child = this.child?.id === sessionId ? this.child : undefined;
    const address = child === undefined ? followSessionAddress(sessionId) : followSubagentAddress(child.parentId, child.id, child.mode);
    const isCurrent = (): boolean => revision === this.revision && this.host === host && this.documentKey() === key;
    const markdown = await readDesktopPlan(host, address, document, isCurrent);
    if (!isCurrent()) { return; }
    this.markdown = markdown;
    this.loading = false;
  }

  private retry(): void {
    this.loadedKey = '';
    this.loadPlan();
  }

  build() {
    Column() {
      Row({ space: 8 }) {
        SymbolGlyph($r('sys.symbol.doc_text')).fontSize(16).fontColor([$r('sys.color.font_secondary')])
        Text($r('app.string.desktop_plan_preview_title')).fontSize(14).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(14).fontColor([$r('sys.color.font_secondary')])
        }
        .key('desktopClosePlanPreview').width(30).height(30).padding(0)
        .accessibilityText($r('app.string.desktop_plan_preview_close')).onClick(this.onClosePreview)
      }
      .width('100%').height(42).padding({ left: 12, right: 6 })
      .border({ width: { bottom: 1 }, color: $r('app.color.workspace_border') })
      if (this.loading) {
        LoadingProgress().width(24).height(24).margin(12).accessibilityText($r('app.string.desktop_plan_preview_loading'))
      } else if (!this.markdown) {
        Row({ space: 6 }) {
          Text($r('app.string.desktop_plan_preview_failed')).fontSize(13)
          Button($r('app.string.desktop_plan_preview_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL }).onClick((): void => { this.retry(); })
        }.padding(12)
      } else {
        Scroll() {
          Column() {
            MarkdownRenderer({ text: this.markdown })
          }
          .width('100%').padding(16).alignItems(HorizontalAlign.Start)
        }
        .key('desktopPlanPreviewDocument').width('100%').layoutWeight(1).align(Alignment.TopStart)
      }
    }
    .width('100%').height('100%').backgroundColor($r('app.color.workspace_canvas'))
    .border({ width: { left: 1 }, color: $r('app.color.workspace_border') })
  }
}
