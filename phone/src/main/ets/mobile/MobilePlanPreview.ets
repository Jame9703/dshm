/**
 * 手机原生壁 · 计划卡片与只读计划预览。
 * 计划卡片对应 WebUI PlanCard：文件图标、单行标题与已审核 / 已请求修改状态，不使用阴影和缩放动画。
 * 预览对应 WebUI PlanPreview：嵌入现有 sheet 的全高只读 Markdown 正文，复用 MarkdownView，
 * 底部提供复制 Markdown 与原文 / 排版切换，按钮沿用工作区的半透明着色和系统沉浸光感材质。
 */
import { PreviewKind, SessionHub } from 'appstate';
import type { PlanFileReader } from 'appstate';
import type { PictureHandle } from './MobileReplyPicture';
import { MobilePlanReference } from './MobilePlanReference';
import { workspaceFile } from './MobileFileLink';
import type { MobileFileLink } from './MobileFileLink';
import type { FilePreview } from 'appstate';
import { MobileFileReader } from './MobileWorkspace';
import { MobileSheetActions } from './MobileSheetActions';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';
import { copyMobileText, MarkdownView } from './MarkdownView';
import { fileArtwork } from './MobileFileArtwork';

interface PlanHeading {
  title: string;
  raw: string;
  end: number;
}

/** 只识别首个非空行的一级标题。保留原文偏移，不对缩进代码或复制内容做 trim。 */
export function mobilePlanHeading(markdown: string): PlanHeading | undefined {
  const match = /^\uFEFF?(?:[ \t]*\r?\n)* {0,3}#[ \t]+([^\r\n]+)(?:\r?\n|$)/.exec(markdown);
  if (!match) { return undefined; }
  const raw = match[1].trim();
  const title = raw.replace(/(?:^|[ \t]+)#+$/, '').trim();
  if (!title || /[\u0000-\u001f\u007f]/.test(title)) { return undefined; }
  return { title: title, raw: raw, end: match[0].length };
}

@Component
export struct MobilePlanTile {
  @Prop title: string = '';
  @Prop status: string = '';
  onOpen: () => void = (): void => {};

  build() {
    Row({ space: 10 }) {
      Image(fileArtwork('plan.md')).width(29).height(29).objectFit(ImageFit.Contain)
      Column({ space: 3 }) {
        Text(this.title)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: 6 }) {
          Text($r('app.string.mobile_plan_document')).fontSize(12).fontColor(Light.TEXT_SECONDARY)
          if (this.status.length > 0) {
            Text(this.status).fontSize(12).fontColor(Light.TEXT_SECONDARY).maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          }
        }.width('100%')
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Text($r('app.string.mobile_plan_open')).fontColor(Light.ACCENT).fontSize(13)
        .fontWeight(FontWeight.Medium)
    }
    .width('100%')
    .constraintSize({ minHeight: 52 })
    .padding({ left: 10, right: 12, top: 8, bottom: 8 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .accessibilityDescription($r('app.string.mobile_plan_open_title', this.title))
    .onClick((): void => { this.onOpen(); })
  }
}

@Component
export struct MobilePlanPreview {
  @Prop markdown: string = '';
  @Prop headerTitle: string = '';
  @Prop bodyFamily: string = '';
  @Prop codeFamily: string = 'monospace';
  @Prop bodySize: number = 15;
  @Prop codeSize: number = 13;
  onBodyHeight: (height: number) => void = (_height: number): void => {};
  onFinding: (finding: boolean) => void = (_finding: boolean): void => {};
  @State private raw: boolean = false;
  @State private finding: boolean = false;
  private mounted: boolean = false;
  private rawHeight: number = 0;
  private formattedHeight: number = 0;
  private reportedHeight: number = 0;
  private reportedFinding: boolean = false;
  @Prop sessionId: string = '';
  @Prop host: number = -1;
  @Prop workspace: string = '';
  isCurrent: (body: string) => boolean = (_body: string): boolean => false;
  @State private referencePath: string = '';
  private referenceLine: number = 0;
  private referenceVersion: number = 0;

  private ownsPlan(body: string, session: string, host: number, root: string): boolean {
    return this.mounted && this.markdown === body && this.sessionId === session && this.host === host &&
      !!root && root === this.workspace && this.isCurrent(body) &&
      SessionHub.shared().planWorkspace(session, host) === root;
  }

  private openReference(link: MobileFileLink): void {
    if (this.finding || this.raw || this.referencePath ||
      !this.ownsPlan(this.markdown, this.sessionId, this.host, this.workspace)) return;
    const target = workspaceFile(link.path, this.workspace, link.line);
    if (!target || target.path !== link.path) return;
    this.referenceVersion++;
    this.referenceLine = target.line;
    this.referencePath = target.path;
    this.onFinding(true);
  }

  private closeReference(): void {
    if (!this.referencePath) return;
    this.getUIContext().getFocusController().clearFocus();
    this.referenceVersion++;
    this.referencePath = '';
    this.onFinding(false);
    this.reportedHeight = 0;
    this.emitHeight();
  }

  private readReference(path: string, line: number, active: () => boolean): Promise<PlanFileReader | undefined> {
    const session = this.sessionId;
    const host = this.host;
    const root = this.workspace;
    const body = this.markdown;
    const version = this.referenceVersion;
    return SessionHub.shared().openPlanFile(session, host, root, path, line, (): boolean =>
      active() && version === this.referenceVersion && this.referencePath === path && this.ownsPlan(body, session, host, root));
  }

  private async readPicture(path: string): Promise<PictureHandle | undefined> {
    const session = this.sessionId;
    const host = this.host;
    const root = this.workspace;
    const body = this.markdown;
    const current = (): boolean => this.ownsPlan(body, session, host, root);
    const uri = await SessionHub.shared().readPlanPicture(session, host, root, body, path, current);
    if (!uri || !current()) return undefined;
    return { uri: uri, open: (): void => {
      if (current()) this.openReference({ path: path, line: 0 });
    } };
  }


  aboutToAppear(): void { this.mounted = true; }

  aboutToDisappear(): void { this.mounted = false; }

  private currentBodyHeight(): number {
    return this.raw ? this.rawHeight : this.formattedHeight;
  }

  private emitHeight(): void {
    if (!this.mounted || this.finding) { return; }
    const height: number = this.currentBodyHeight();
    if (height <= 0 || height === this.reportedHeight) { return; }
    this.reportedHeight = height;
    this.onBodyHeight(height);
  }

  private reportHeight(height: number, raw: boolean): void {
    if (!this.mounted || raw !== this.raw) { return; }
    const measured: number = Math.ceil(Number(height));
    if (!Number.isFinite(measured) || measured <= 0) { return; }
    if (raw) { this.rawHeight = measured; } else { this.formattedHeight = measured; }
    this.emitHeight();
  }

  private updateFinding(finding: boolean): void {
    this.finding = finding;
    if (!this.mounted || this.reportedFinding === finding) { return; }
    this.reportedFinding = finding;
    this.onFinding(finding);
  }

  private searchPage(): FilePreview {
    return {
      path: 'plan.md', name: 'plan.md', kind: PreviewKind.TEXT, text: this.markdown,
      language: '', size: this.markdown.length, truncated: false, note: ''
    };
  }

  private closeSearch(): void {
    this.getUIContext().getFocusController().clearFocus();
    this.updateFinding(false);
    // 退出搜索后强制重报当前视图的自然高度，便于宿主从 LARGE 恢复为内容高度。
    this.reportedHeight = 0;
    this.emitHeight();
  }

  // 历史计划与审核全文只在排版视图去掉重复标题。原文、复制和查找都保留完整 Markdown。
  private formattedBody(): string {
    const title = this.headerTitle.trim();
    if (!title) { return this.markdown; }
    const heading = mobilePlanHeading(this.markdown);
    if (!heading || (title !== heading.title && title !== heading.raw)) { return this.markdown; }
    const body = this.markdown.slice(heading.end).replace(/^(?:[ \t]*\r?\n)+/, '');
    return body.trim() ? body : this.markdown;
  }

  @Builder
  MarkdownBody() {
    if (this.markdown.length > 0) {
      Scroll() {
        MarkdownView({
          text: this.formattedBody(),
          workspace: this.workspace,
          pictureId: this.sessionId,
          documentPath: this.workspace ? 'plan.md' : '',
          loadPicture: (path: string): Promise<PictureHandle | undefined> => this.readPicture(path),
          onFileLink: (link: MobileFileLink): void => { this.openReference(link); },
          textColor: Light.TEXT,
          secondaryColor: Light.TEXT_SECONDARY,
          accentColor: Light.ACCENT,
          codeBackground: Light.SURFACE_ALT,
          dividerColor: Light.DIVIDER,
          bodyFamily: this.bodyFamily,
          codeFamily: this.codeFamily,
          bodySize: this.bodySize,
          codeSize: this.codeSize
        })
          .onAreaChange((_old: Area, area: Area): void => {
            this.reportHeight(Number(area.height), false);
          })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)
      .padding({ left: 6, right: 6, top: 4, bottom: 8 })
    } else {
      Text($r('app.string.mobile_plan_preview_empty'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
        .layoutWeight(1)
    }
  }

  @Builder
  RawBody() {
    if (this.markdown.length > 0) {
      Scroll() {
        Text(this.markdown)
          .fontFamily(this.codeFamily)
          .fontSize(this.codeSize)
          .lineHeight(this.codeSize * 1.7)
          .fontColor(Light.TEXT)
          .width('100%')
          .textAlign(TextAlign.Start)
          .wordBreak(WordBreak.BREAK_ALL)
          .copyOption(CopyOptions.LocalDevice)
          .onAreaChange((_old: Area, area: Area): void => {
            this.reportHeight(Number(area.height), true);
          })
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      .scrollBar(BarState.Auto)
      .padding({ left: 6, right: 6, top: 4, bottom: 8 })
    } else {
      Text($r('app.string.mobile_plan_preview_empty'))
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .width('100%')
        .layoutWeight(1)
    }
  }

  @Builder
  PlanBody() {
    Column({ space: 10 }) {
      Stack({ alignContent: Alignment.Top }) {
        // Leave the original scroll and Markdown nodes mounted while searching the source.
        Column() {
          if (this.raw) {
            this.RawBody()
          } else {
            this.MarkdownBody()
          }
        }.width('100%').height('100%')
        .visibility(this.finding ? Visibility.Hidden : Visibility.Visible)
        .enabled(!this.finding)
        if (this.finding) {
          MobileFileReader({
            page: this.searchPage(), searchOnly: true, readOnly: true, codeFamily: this.codeFamily,
            onCloseSearch: (): void => { this.closeSearch(); }
          }).width('100%').height('100%')
        }
      }.width('100%').layoutWeight(1)
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 8 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph(this.finding ? $r('sys.symbol.xmark') : $r('sys.symbol.magnifyingglass'))
              .fontSize(19).fontColor([neutralText()])
          }.width(44).height(44)
          .id('mobile-plan-find')
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .accessibilityText(this.finding ? $r('app.string.mobile_find_close') : $r('app.string.mobile_plan_find_hint'))
          .enabled(this.markdown.length > 0)
          .focusOnTouch(false)
          .onClick((): void => {
            if (this.finding) this.closeSearch();
            else this.updateFinding(true);
          })
          Button() {
            Text(this.raw ? $r('app.string.mobile_plan_preview_formatted') : $r('app.string.mobile_plan_preview_raw'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(neutralText())
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
          .systemMaterial(actionButtonMaterial(neutralTint()))
          .accessibilityText(this.raw ? $r('app.string.mobile_plan_preview_show_formatted_aria')
            : $r('app.string.mobile_plan_preview_show_raw_aria'))
          .onClick((): void => {
            if (this.finding) this.closeSearch();
            this.raw = !this.raw;
          })
          Button() {
            Text($r('app.string.mobile_plan_preview_copy'))
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Color.White)
          }
          .height(44)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(this.markdown.length > 0)
          .accessibilityText($r('app.string.mobile_plan_preview_copy_aria'))
          .onClick((): void => { copyMobileText(this.getUIContext(), this.markdown); })
        }
        .width('100%')
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: 14, right: 14, bottom: 12 })
  }

  build() {
    Stack() {
      Column() {
        this.PlanBody()
      }.width('100%').height('100%')
      .visibility(this.referencePath ? Visibility.Hidden : Visibility.Visible)
      .enabled(!this.referencePath)
      if (this.referencePath) {
        MobilePlanReference({
          path: this.referencePath, line: this.referenceLine,
          bodyFamily: this.bodyFamily, codeFamily: this.codeFamily,
          openFile: (path: string, line: number, active: () => boolean): Promise<PlanFileReader | undefined> =>
            this.readReference(path, line, active),
          onBack: (): void => { this.closeReference(); }
        }).width('100%').height('100%')
          .transition(TransitionEffect.move(TransitionEdge.END).combine(TransitionEffect.OPACITY)
            .animation({ duration: 280, curve: Curve.EaseOut }))
      }
    }.width('100%').height('100%')
  }
}