import { KeyCode } from '@kit.InputKit';
import { getString } from 'connection';
import { WORKSPACE_FILES_STAT_ENDPOINT } from 'dshcompat';
import { copyText, mimeTypeForName } from 'platform';
import {
  desktopAppliedSummary, DesktopChangedFile, DesktopChangeSummary, DesktopChangeTarget, DesktopDeliveredFile,
  DesktopTurnArtifacts
} from './DesktopArtifacts';
import { DesktopArtifactFileOpenButton } from './DesktopArtifactFileOpenButton';
import { DesktopHostActions } from './DesktopHostActions';
import { desktopMenuOptions } from './DesktopMenuOptions';
import { DesktopFileContextAction, DesktopFileContextItem, desktopFileContextCopyPath,
  desktopFileContextPathItems, desktopFileContextTransferItems } from './DesktopFileContextModel';
import { desktopMarkdownFileMenuIcon, desktopMarkdownFileMenuTitle,
  desktopMarkdownReferenceAction } from './DesktopMarkdownFileMenu';
import { DesktopReferenceAction } from './DesktopReferenceActions';

const COLLAPSED_FILES: number = 4;

interface DesktopDeliveryContext {
  generation: number;
  owner: string;
  host: DesktopHostActions;
  file: DesktopDeliveredFile;
  absolutePath: string;
  copyPath: string;
  offset: Position;
}

@Component
export struct DesktopArtifactsPane {
  @Prop contentMaxWidth: number = 712;
  host?: DesktopHostActions;
  @Prop @Watch('dismissDeliveryContext') sessionId: string = '';
  @Prop @Watch('dismissDeliveryContext') directory: string = '';
  @Prop canAddReference: boolean = false;
  @Prop locale: string = 'en';
  @Prop @Watch('reload') artifacts: DesktopTurnArtifacts | undefined = undefined;
  @Prop @Watch('reload') showCodeDiff: boolean = true;
  onFile: (path: string, name: string) => void = (_path: string, _name: string): void => {};
  onFileAction: (path: string, name: string, reveal: boolean) => void =
    (_path: string, _name: string, _reveal: boolean): void => {};
  onReview: (target: DesktopChangeTarget) => void = (_target: DesktopChangeTarget): void => {};
  onReferenceAction: (owner: string, action: DesktopReferenceAction, path: string, name: string) => void =
    (_owner: string, _action: DesktopReferenceAction, _path: string, _name: string): void => {};

  @State private summary: DesktopChangeSummary | undefined = undefined;
  @State private expandedFiles: boolean = false;
  @State private expandedChanges: boolean = false;
  @State private deliveryContext?: DesktopDeliveryContext = undefined;
  private deliveryAction?: DesktopFileContextAction;
  private deliveryContextGeneration: number = 0;
  private mounted: boolean = false;
  private revision: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    this.reload();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.dismissDeliveryContext();
    this.revision++;
  }

  private dismissDeliveryContext(): void {
    this.deliveryContextGeneration++;
    this.deliveryContext = undefined;
    this.deliveryAction = undefined;
  }

  private deliveryExists(file: DesktopDeliveredFile): boolean {
    return this.artifacts?.files.some((row: DesktopDeliveredFile): boolean =>
      row.id === file.id && row.path === file.path) === true;
  }

  private async showDeliveryContext(file: DesktopDeliveredFile, offset: Position): Promise<void> {
    const owner = this.sessionId;
    const host = this.host;
    if (!this.mounted || !owner || host === undefined || !file.path || file.path.includes('\0') ||
      !this.deliveryExists(file)) { return; }
    this.dismissDeliveryContext();
    const generation = this.deliveryContextGeneration;
    const result = await host.call(WORKSPACE_FILES_STAT_ENDPOINT, { 'workspaceFileScopeId': owner, 'path': file.path })
      .catch((): undefined => undefined);
    if (!this.mounted || this.deliveryContextGeneration !== generation || owner !== this.sessionId || host !== this.host ||
      !this.deliveryExists(file)) { return; }
    const absolute = result?.ok ? getString(result.value, 'absolutePath') ?? '' : '';
    const verified = absolute.includes('\0') ? '' : absolute;
    this.deliveryContext = { generation: generation, owner: owner, host: host, file: file, absolutePath: verified,
      copyPath: verified || desktopFileContextCopyPath(this.directory, file.path) || file.path, offset: offset };
  }

  private async finishDeliveryContext(generation: number): Promise<void> {
    const menu = this.deliveryContext;
    if (menu === undefined || menu.generation !== generation) { return; }
    const action = this.deliveryAction;
    this.dismissDeliveryContext();
    if (!this.mounted || menu.owner !== this.sessionId || menu.host !== this.host || action === undefined ||
      !this.deliveryExists(menu.file)) { return; }
    if (action === DesktopFileContextAction.COPY_PATH) {
      if (await copyText(menu.copyPath) && this.mounted && menu.owner === this.sessionId && menu.host === this.host) {
        this.getUIContext().getPromptAction().showToast({ message: $r('app.string.desktop_file_context_copied') });
      }
    } else if (action !== DesktopFileContextAction.ADD_TO_CHAT || this.canAddReference) {
      this.onReferenceAction(menu.owner, desktopMarkdownReferenceAction(action), menu.file.path, menu.file.name);
    }
  }

  private deliveryMenuOptions(file: DesktopDeliveredFile): ContextMenuOptions {
    const material = desktopMenuOptions(Placement.BottomLeft).systemMaterial;
    const menu = this.deliveryContext;
    if (menu === undefined || menu.file.id !== file.id) { return { placement: Placement.BottomLeft, systemMaterial: material }; }
    return { placement: Placement.BottomLeft, systemMaterial: material, offset: menu.offset,
      onDisappear: (): void => { this.finishDeliveryContext(menu.generation); } };
  }

  private deliveryMenuMouse(event: MouseEvent, file: DesktopDeliveredFile): void {
    if (event.button !== MouseButton.Right) { return; }
    if (event.action === MouseAction.Press) { event.stopPropagation(); }
    else if (event.action === MouseAction.Release) {
      event.stopPropagation();
      this.showDeliveryContext(file, { x: event.x, y: event.y - Number(event.target.area.height) });
    }
  }

  private deliveryMenuKey(event: KeyEvent, file: DesktopDeliveredFile): boolean {
    if (event.type !== KeyType.Down || event.metaKey === 1 || event.getModifierKeyState?.(['Alt']) === true ||
      event.getModifierKeyState?.(['Ctrl']) === true || !(event.keyCode === KeyCode.KEYCODE_MENU ||
        (event.keyCode === KeyCode.KEYCODE_F10 && event.getModifierKeyState?.(['Shift']) === true))) { return false; }
    event.stopPropagation();
    this.showDeliveryContext(file, { x: 0, y: 0 });
    return true;
  }

  private deliveryNativeAvailable(): boolean {
    return this.deliveryContext?.absolutePath.startsWith('/') === true &&
      this.getUIContext().getSharedLocalStorage()?.get<Object>('dshDesktopPreviewContext') !== undefined;
  }

  @Builder
  private DeliveryMenuItem(action: DesktopFileContextAction, enabled: boolean) {
    MenuItem({ content: desktopMarkdownFileMenuTitle(action), startIcon: desktopMarkdownFileMenuIcon(action) })
      .key('desktopDeliveryFileContext-' + action).enabled(enabled)
      .onChange((_selected: boolean): void => { this.deliveryAction = action; })
  }

  @Builder
  private DeliveryMenu() {
    Menu() {
      MenuItemGroup() {
        ForEach(desktopFileContextPathItems(false, this.deliveryNativeAvailable(), !!this.deliveryContext?.absolutePath,
          !!this.deliveryContext?.copyPath), (item: DesktopFileContextItem): void => {
          this.DeliveryMenuItem(item.action, item.enabled)
        }, (item: DesktopFileContextItem): string => item.action)
      }
      MenuItemGroup() {
        ForEach(desktopFileContextTransferItems(mimeTypeForName(this.deliveryContext?.file.path ?? '').startsWith('image/'),
          this.deliveryNativeAvailable(), this.deliveryNativeAvailable()), (item: DesktopFileContextItem): void => {
          this.DeliveryMenuItem(item.action, item.enabled)
        }, (item: DesktopFileContextItem): string => item.action)
      }
      MenuItemGroup() {
        this.DeliveryMenuItem(DesktopFileContextAction.ADD_TO_CHAT, this.canAddReference && !!this.deliveryContext?.absolutePath)
      }
    }.width(216)
  }

  private async reload(): Promise<void> {
    const revision = ++this.revision;
    this.summary = undefined;
    const artifacts = this.artifacts;
    if (!this.showCodeDiff || artifacts === undefined) {
      return;
    }
    const summary = artifacts.changeSequence >= 0 ? await this.host?.changeSummary(this.sessionId, artifacts.changeSequence) : undefined;
    if (revision === this.revision) {
      this.summary = summary ?? (artifacts.applied.length > 0 ? desktopAppliedSummary(artifacts) : undefined);
    }
  }

  private openReview(index: number): void {
    const summary = this.summary;
    const sequence = this.artifacts?.changeSequence ?? -1;
    if (this.showCodeDiff && summary !== undefined) {
      this.onReview({ sessionId: this.sessionId, sequence: sequence, summary: summary, index: index });
    }
  }

  private fileOptions(file: DesktopDeliveredFile): MenuElement[] {
    return [
      { value: '在侧边栏预览', action: (): void => { this.onFile(file.path, file.name); } },
      { value: '用系统预览打开', action: (): void => { this.onFileAction(file.path, file.name, false); } },
      { value: '在文件夹中显示', action: (): void => { this.onFileAction(file.path, file.name, true); } }
    ];
  }

  @Builder
  private ChangeCounts(added: number, deleted: number) {
    Text(`+${added}`).fontSize(12).fontFamily('monospace').fontColor($r('app.color.desktop_diff_add_count'))
    Text(`−${deleted}`).fontSize(12).fontFamily('monospace').fontColor($r('app.color.desktop_diff_delete_count'))
  }

  @Builder
  private Changes(summary: DesktopChangeSummary) {
    Column({ space: 2 }) {
      Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Row({ space: 7 }) {
          SymbolGlyph($r('sys.symbol.doc_text')).fontSize(17).fontColor([$r('sys.color.font_secondary')])
          Text(summary.applied ? `工具改动 · ${summary.total} 个文件` :
            summary.total === 1 ? `已编辑 ${summary.files[0].display}` : `已编辑 ${summary.total} 个文件`)
            .fontSize(14).fontWeight(FontWeight.Medium).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          if (!summary.applied) {
            this.ChangeCounts(summary.added, summary.deleted)
          }
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(10).fontColor([$r('sys.color.font_tertiary')])
        }.width('100%')
      }
      .width('100%').padding({ left: 11, right: 11, top: 6, bottom: 6 }).borderRadius(7)
      .accessibilityDescription('在侧边栏查看本轮改动').onClick((): void => { this.openReview(0); })
      if (summary.total > 1) {
        ForEach(this.expandedChanges ? summary.files : summary.files.slice(0, COLLAPSED_FILES),
          (file: DesktopChangedFile, index: number): void => {
            Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
              Row({ space: 7 }) {
                Text(file.display).fontSize(13).fontColor($r('sys.color.font_primary')).maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                if (file.binary || file.oversized) {
                  Text(file.binary ? '二进制' : '过大').fontSize(12).fontColor($r('sys.color.font_secondary'))
                } else if (!summary.applied) {
                  this.ChangeCounts(file.added, file.deleted)
                }
              }.width('100%')
            }
            .width('100%').height(30).padding({ left: 12, right: 13 }).borderRadius(6)
            .accessibilityDescription(`查看 ${file.display} 的改动`).onClick((): void => { this.openReview(index); })
          }, (file: DesktopChangedFile): string => file.path)
        if (summary.files.length > COLLAPSED_FILES) {
          Button(this.expandedChanges ? '收起' : `全部 ${summary.files.length} 个文件`, { buttonStyle: ButtonStyleMode.TEXTUAL })
            .onClick((): void => { this.expandedChanges = !this.expandedChanges; })
        }
      }
    }
    .width('100%').padding(4).borderRadius(12).backgroundColor($r('app.color.workspace_panel'))
  }

  @Builder
  private Delivered(file: DesktopDeliveredFile) {
    Row({ space: 3 }) {
      Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Row({ space: 9 }) {
          SymbolGlyph($r('sys.symbol.doc_text')).fontSize(20).fontColor([$r('sys.color.font_secondary')])
          Column({ space: 3 }) {
            Text(file.name).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).fontSize(14)
            Text(file.description || (file.name.lastIndexOf('.') > 0 ?
              file.name.substring(file.name.lastIndexOf('.') + 1).toUpperCase() : '文件'))
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
              .fontSize(12).fontColor($r('sys.color.font_secondary'))
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        }.width('100%')
      }
      .key('desktopDeliveredFile-' + file.id).layoutWeight(1).borderRadius(8).padding(9)
      .accessibilityDescription(`在侧边栏预览 ${file.path}`)
      .onMouse((event: MouseEvent): void => { this.deliveryMenuMouse(event, file); })
      .onKeyEvent((event: KeyEvent): boolean => this.deliveryMenuKey(event, file))
      .priorityGesture(LongPressGesture({ duration: 420 }).allowedTypes([SourceTool.Finger, SourceTool.Pen])
        .onAction((event: GestureEvent): void => {
          const point = event.fingerList[0];
          if (point !== undefined) {
            this.showDeliveryContext(file, { x: point.localX, y: point.localY - Number(event.target.area.height) });
          }
        }))
      .bindContextMenu(this.deliveryContext?.file.id === file.id, this.DeliveryMenu(), this.deliveryMenuOptions(file))
      .onClick((): void => { this.dismissDeliveryContext(); this.onFile(file.path, file.name); })
      DesktopArtifactFileOpenButton({
        host: this.host, sessionId: this.sessionId, sequence: file.sequence, index: file.index,
        changed: false, locale: this.locale, shown: this.mounted, scope: 'presented-' + file.id
      })
      Button('⋯', { buttonStyle: ButtonStyleMode.TEXTUAL }).width(32).padding(0)
        .accessibilityDescription(`${file.name} 操作`).bindMenu(this.fileOptions(file), desktopMenuOptions(Placement.BottomRight))
    }
    .width('100%').padding(4).borderRadius(12).backgroundColor($r('app.color.workspace_panel'))
  }

  build() {
    Column({ space: 6 }) {
      if (this.showCodeDiff && this.summary !== undefined && this.summary.files.length > 0) {
        this.Changes(this.summary)
      }
      ForEach(this.expandedFiles ? this.artifacts?.files ?? [] : this.artifacts?.files.slice(0, COLLAPSED_FILES) ?? [],
        (file: DesktopDeliveredFile): void => { this.Delivered(file) }, (file: DesktopDeliveredFile): string => file.id)
      if ((this.artifacts?.files.length ?? 0) > COLLAPSED_FILES) {
        Button(this.expandedFiles ? '收起' : `全部 ${this.artifacts?.files.length ?? 0} 个文件`,
          { buttonStyle: ButtonStyleMode.TEXTUAL }).onClick((): void => { this.expandedFiles = !this.expandedFiles; })
      }
    }
    .width('100%').constraintSize({ maxWidth: this.contentMaxWidth }).alignItems(HorizontalAlign.Start)
  }
}
