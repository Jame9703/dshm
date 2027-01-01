/**
 * 手机原生壁 · 助手回合文件交付卡片。
 * 对齐 .52 deliverables/presented：仅展示文件名与简短说明，不加载远程内容，
 * 不暴露绝对路径或完整描述；默认最多展示 3 件，更多可展开/收起。
 * 工作区内文件点按定位，其余只给简短提示；长按复制文件名。
 * 单层卡片贴合 MobilePlanPreview，图标复用 WebUI 文件图形，按压只改变底色，
 * 不缩放、不叠加卡片、不使用常驻光效。
 */
import { fileArtwork } from './MobileFileArtwork';
import type { PresentedDocument } from 'appstate';
import { adaptiveMaterial, immersiveMaterialSupported, localizedOr } from 'platform';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';
import { Light } from './MobileTheme';
import { copyMobileText } from './MarkdownView';

const COLLAPSED_LIMIT: number = 3;
const BRIEF_DESCRIPTION_LIMIT: number = 40;
const LONG_PRESS_CLICK_GUARD_MS: number = 700;

function baseName(raw: string): string {
  const trimmed: string = raw.trim();
  let end: number = trimmed.length;
  while (end > 0) {
    const ch: string = trimmed.charAt(end - 1);
    if (ch === '/' || ch === '\\') {
      end--;
    } else {
      break;
    }
  }
  const value: string = trimmed.substring(0, end);
  const slash: number = value.lastIndexOf('/');
  const backslash: number = value.lastIndexOf('\\');
  const at: number = slash > backslash ? slash : backslash;
  return at < 0 ? value : value.substring(at + 1);
}

function extensionOf(name: string): string {
  const dot: number = name.lastIndexOf('.');
  if (dot <= 0 || dot >= name.length - 1) {
    return '';
  }
  const ext: string = name.substring(dot + 1);
  if (ext.length > 8 || !/^[a-z0-9]+$/i.test(ext)) {
    return '';
  }
  return ext.toUpperCase();
}

function isAbsolutePathToken(token: string): boolean {
  if (token.length === 0) {
    return false;
  }
  const first: string = token.charAt(0);
  if (first === '/' || first === '\\' || first === '~') {
    return true;
  }
  if (token.length >= 3 && token.charAt(1) === ':' &&
    (token.charAt(2) === '/' || token.charAt(2) === '\\')) {
    return /^[A-Za-z]$/.test(first);
  }
  return false;
}

function stripTrailingNote(text: string): string {
  let value: string = text.trim();
  for (let round: number = 0; round < 2; round++) {
    const last: string = value.charAt(value.length - 1);
    if (last !== ')' && last !== '）') {
      break;
    }
    const open: string = last === ')' ? '(' : '（';
    const start: number = value.lastIndexOf(open);
    if (start < 0) {
      break;
    }
    const inner: string = value.substring(start + 1, value.length - 1);
    if (inner.indexOf(')') >= 0 || inner.indexOf('）') >= 0) {
      break;
    }
    const before: string = value.substring(0, start).trim();
    if (before.length === 0) {
      break;
    }
    value = before;
  }
  return value;
}

function briefDescription(raw: string, path: string, name: string): string {
  let text: string = raw.replace(/\s+/g, ' ').trim();
  if (text.length === 0) {
    return '';
  }
  const trimmedPath: string = path.trim();
  if (trimmedPath.length > 0 && name.length > 0 && text.indexOf(trimmedPath) >= 0) {
    text = text.split(trimmedPath).join(name);
  }
  text = stripTrailingNote(text);
  if (text.length === 0) {
    return '';
  }
  const tokens: string[] = text.split(' ');
  const parts: string[] = [];
  for (let i: number = 0; i < tokens.length; i++) {
    const token: string = tokens[i];
    if (token.length === 0) {
      continue;
    }
    if (isAbsolutePathToken(token)) {
      if (name.length > 0 && parts.indexOf(name) < 0) {
        parts.push(name);
      }
    } else {
      parts.push(token);
    }
  }
  text = parts.join(' ').trim();
  if (text.length === 0 || (name.length > 0 && text === name)) {
    return '';
  }
  if (text.length > BRIEF_DESCRIPTION_LIMIT) {
    text = text.substring(0, BRIEF_DESCRIPTION_LIMIT - 1) + '…';
  }
  return text;
}

@Component
export struct MobileDeliverables {
  @Prop files: PresentedDocument[] = [];
  canLocate: (path: string) => boolean = (_path: string): boolean => false;
  onLocate: (path: string) => void = (_path: string): void => {};
  onPreview: (path: string) => void = (_path: string): void => {};
  onToggle: (expanding: boolean) => void = (_expanding: boolean): void => {};
  @Prop writable: boolean = false;
  onAction: (path: string, action: string) => void = (_path: string, _action: string): void => {};
  @State private menuPath: string = '';
  @State private expanded: boolean = false;
  private copiedAt: number = 0;

  private label(id: Resource): string {
    return localizedOr(getContext(this), id, '');
  }

  private displayName(path: string): string {
    const name: string = baseName(path);
    if (name.length > 0) {
      return name;
    }
    return this.label($r('app.string.mobile_deliverables_file'));
  }

  private detailOf(item: PresentedDocument): string {
    const name: string = baseName(item.path);
    const brief: string = briefDescription(item.description, item.path, name);
    if (brief.length > 0) {
      return brief;
    }
    const ext: string = extensionOf(name);
    const fileLabel: string = this.label($r('app.string.mobile_deliverables_file'));
    if (ext.length > 0 && fileLabel.length > 0) {
      return ext + ' ' + fileLabel;
    }
    if (ext.length > 0) {
      return ext;
    }
    return fileLabel;
  }

  private rowAria(item: PresentedDocument): string {
    const name: string = this.displayName(item.path);
    const detail: string = this.detailOf(item);
    const separator: string = this.label($r('app.string.mobile_deliverables_aria_separator'));
    const action: string = this.label(this.canLocate(item.path)
      ? $r('app.string.mobile_deliverables_locate_hint')
      : $r('app.string.mobile_deliverables_unlocatable'));
    const copyHint: string = this.label($r('app.string.mobile_deliverables_copy_hint'));
    if (detail.length > 0) {
      return name + separator + detail + separator + action + separator + copyHint;
    }
    return name + separator + action + separator + copyHint;
  }

  private visibleFiles(): PresentedDocument[] {
    if (this.expanded || this.files.length <= COLLAPSED_LIMIT) {
      return this.files;
    }
    return this.files.slice(0, COLLAPSED_LIMIT);
  }

  private toggleExpanded(): void {
    if (this.files.length > COLLAPSED_LIMIT) {
      const next: boolean = !this.expanded;
      this.onToggle(next);
      this.expanded = next;
    }
  }

  private copyName(path: string): void {
    const name: string = baseName(path);
    if (name.length === 0) {
      return;
    }
    this.copiedAt = Date.now();
    copyMobileText(this.getUIContext(), name);
  }

  private openFile(item: PresentedDocument): void {
    if (Date.now() - this.copiedAt < LONG_PRESS_CLICK_GUARD_MS) {
      return;
    }
    if (this.canLocate(item.path)) {
      this.onLocate(item.path);
      return;
    }
    this.getUIContext().getPromptAction().showToast({
      message: $r('app.string.mobile_deliverables_unlocatable')
    });
  }

  private fileMenu(item: PresentedDocument): CustomPopupOptions {
    const options: CustomPopupOptions = {
      builder: (): void => this.Actions(item),
      placement: Placement.TopRight,
      enableArrow: false,
      focusable: false,
      autoCancel: true,
      radius: 20,
      targetSpace: 5,
      systemMaterial: this.menuPath === item.path ? adaptiveMaterial(false, Light.GLASS_SHADE) : undefined,
      onStateChange: (event: PopupStateChangeParam): void => {
        if (!event.isVisible && this.menuPath === item.path) { this.menuPath = ''; }
      }
    };
    if (!immersiveMaterialSupported()) { options.popupColor = Light.CARD_STRONG; }
    return options;
  }

  @Builder
  Action(item: PresentedDocument, key: string, icon: WebUiGlyph, label: Resource) {
    Row({ space: 12 }) {
      if (icon === WebUiGlyph.NONE) {
        SymbolGlyph($r('sys.symbol.arrow_down')).fontSize(18).fontColor([Light.TEXT])
      } else {
        WebUiIcon({ glyph: icon, iconSize: 17, color: Light.TEXT })
      }
      Text(label).fontSize(15).fontColor(Light.TEXT).maxLines(1)
    }
    .width('100%').height(44)
    .padding({ left: 12, right: 8 })
    .borderRadius(14)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .focusOnTouch(false)
    .onClick((): void => {
      if (this.menuPath !== item.path) { return; }
      this.menuPath = '';
      this.onAction(item.path, key);
    })
  }

  @Builder
  Actions(item: PresentedDocument) {
    Column() {
      if (this.writable) {
        this.Action(item, 'mention', WebUiGlyph.LINK, $r('app.string.mobile_deliverables_mention'))
        if (this.files.length > 1) {
          this.Action(item, 'all', WebUiGlyph.LAYERS,
            $r('app.string.mobile_deliverables_mention_all', this.files.length))
        }
      }
      this.Action(item, 'copy', WebUiGlyph.COPY, $r('app.string.mobile_files_copy_path'))
      this.Action(item, 'share', WebUiGlyph.SHARE, $r('app.string.mobile_files_share_original'))
      this.Action(item, 'save', WebUiGlyph.NONE, $r('app.string.mobile_files_save_original'))
    }
    .width(202).padding(6)
  }

  @Builder
  MoreButton(item: PresentedDocument) {
    Button({ type: ButtonType.Circle }) {
      Row({ space: 3 }) {
        Circle().width(3).height(3).fill(Light.TEXT_SECONDARY)
        Circle().width(3).height(3).fill(Light.TEXT_SECONDARY)
        Circle().width(3).height(3).fill(Light.TEXT_SECONDARY)
      }
    }
    .width(36).height(40)
    .backgroundColor(Color.Transparent)
    .focusOnTouch(false)
    .accessibilityText($r('app.string.mobile_deliverables_more', this.displayName(item.path)))
    .onClick((): void => { this.menuPath = this.menuPath === item.path ? '' : item.path; })
    .bindPopup(this.menuPath === item.path, this.fileMenu(item))
  }

  @Builder
  PreviewButton(item: PresentedDocument) {
    Text($r('app.string.mobile_deliverables_preview'))
      .fontSize(13)
      .fontWeight(FontWeight.Medium)
      .fontColor(Light.ACCENT)
      .maxLines(1)
      .constraintSize({ minWidth: 44, minHeight: 44 })
      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .borderRadius(12)
      .backgroundColor(Color.Transparent)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .clickEffect(null)
      .accessibilityText($r('app.string.mobile_deliverables_preview_aria', this.displayName(item.path)))
      .onClick((): void => {
        if (Date.now() - this.copiedAt >= LONG_PRESS_CLICK_GUARD_MS) { this.onPreview(item.path); }
      })
  }

  @Builder
  DeliverableRow(item: PresentedDocument, index: number) {
    if (index > 0) {
      Divider()
        .strokeWidth(0.5)
        .color(Light.DIVIDER)
        .margin({ left: 52, right: 8 })
    }
    Row() {
      Row({ space: 10 }) {
        Stack({ alignContent: Alignment.Center }) {
          Image(fileArtwork(item.path)).width(26).height(26)
        }
        .width(36)
        .height(36)
        .borderRadius(10)
        .backgroundColor(Light.TILE_BG)
        .border({ width: 0.5, color: Light.TILE_BORDER })

        Column({ space: 2 }) {
          Text(this.displayName(item.path))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
          Text(this.detailOf(item))
            .fontSize(12)
            .lineHeight(16)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .width('100%')
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

      }
      .layoutWeight(1)
      .constraintSize({ minHeight: 56 })
      .padding({ left: 6, right: 8, top: 8, bottom: 8 })
      .borderRadius(12)
      .alignItems(VerticalAlign.Center)
      .backgroundColor(Color.Transparent)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .clickEffect(null)
      .accessibilityGroup(true)
      .accessibilityText(this.rowAria(item))
      .gesture(LongPressGesture({ duration: 460, repeat: false }).onAction((): void => {
        this.copyName(item.path);
      }))
      .onClick((): void => {
        this.openFile(item);
      })

      if (this.canLocate(item.path)) {
        this.PreviewButton(item)
        this.MoreButton(item)
      }
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
    .padding({ right: 4 })
  }

  @Builder
  ToggleRow() {
    Row({ space: 6 }) {
      Text(this.expanded ? $r('app.string.mobile_deliverables_collapse')
        : $r('app.string.mobile_deliverables_expand', this.files.length))
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(Light.ACCENT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
        .fontSize(11)
        .fontColor([Light.ACCENT])
    }
    .width('100%')
    .constraintSize({ minHeight: 44 })
    .justifyContent(FlexAlign.Center)
    .alignItems(VerticalAlign.Center)
    .borderRadius(12)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .accessibilityText(this.expanded ? $r('app.string.mobile_deliverables_collapse_aria')
      : $r('app.string.mobile_deliverables_expand_aria', this.files.length))
    .onClick((): void => {
      this.toggleExpanded();
    })
  }

  build() {
    Column() {
      if (this.files.length > 0) {
        Column() {
          ForEach(this.visibleFiles(), (item: PresentedDocument, index: number) => {
            this.DeliverableRow(item, index)
          }, (item: PresentedDocument, index: number): string => index + '|' + item.path + '|' + item.description)
          if (this.files.length > COLLAPSED_LIMIT) {
            Divider()
              .strokeWidth(0.5)
              .color(Light.DIVIDER)
              .margin({ left: 52, right: 8 })
            this.ToggleRow()
          }
        }
        .width('100%')
        .padding({ left: 4, right: 4, top: 4, bottom: 4 })
        .borderRadius(16)
        .backgroundColor(Light.SURFACE)
        .border({ width: 0.5, color: Light.TILE_BORDER })
      }
    }
    .width('100%')
  }
}