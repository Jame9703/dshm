/** 当前轮次的事项以及用户主动查看的发送队列。 */
import { MobileSheetActions } from './MobileSheetActions';
import type { MessageAttachment, QueuedItem, TurnTodo } from 'appstate';
import { formatBytes } from 'appstate';
import { MobileThumbnail } from './MobileThumbnail';
import { fileArtwork } from './MobileFileArtwork';
import { maskedDisplay } from './MobileSecretDisplay';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint } from './MobileTheme';
import { copyMobileText } from './MarkdownView';

export function todoSummary(todos: TurnTodo[]): string {
  let done: number = 0;
  let active: number = 0;
  let label: string = '';
  for (const item of todos) {
    if (item.status === 'completed') {
      done++;
    } else if (item.status === 'in_progress') {
      active++;
      if (!label) { label = maskedDisplay(item.content); }
    }
  }
  const progress: string = done + '/' + todos.length;
  if (!label) { return progress; }
  return active > 1 ? progress + '  +' + (active - 1) + '  ' + label : progress + '  ' + label;
}

@Component
export struct MobileTodoPanel {
  @Prop todos: TurnTodo[] = [];

  build() {
    List({ space: 4 }) {
      ForEach(this.todos, (item: TurnTodo) => {
        ListItem() {
          Row({ space: 12 }) {
            Stack({ alignContent: Alignment.Center }) {
              if (item.status === 'completed') {
                SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(20).fontColor([Light.SUCCESS])
              } else {
                Circle().width(17).height(17)
                  .strokeWidth(item.status === 'in_progress' ? 3 : 1.5)
                  .stroke(item.status === 'in_progress' ? Light.ACCENT : Light.TEXT_TERTIARY)
                  .fill(item.status === 'in_progress' ? Light.ACCENT_SOFT : Color.Transparent)
              }
            }
            .width(20)
            .height(20)
            Text(maskedDisplay(item.content))
              .layoutWeight(1)
              .fontSize(15)
              .lineHeight(22)
              .fontColor(item.status === 'completed' ? Light.TEXT_SECONDARY : Light.TEXT)
              .copyOption(CopyOptions.LocalDevice)
          }
          .width('100%')
          .padding(13)
          .borderRadius(15)
          .backgroundColor(item.status === 'in_progress' ? Light.PRESS_BG : Color.Transparent)
          .accessibilityGroup(true)
          .accessibilityDescription(item.status === 'completed' ? $r('app.string.mobile_task_done')
            : item.status === 'pending' ? $r('app.string.mobile_task_pending') : $r('app.string.mobile_task_active'))
        }
      }, (item: TurnTodo, index: number) => JSON.stringify([index, item.status, item.content]))
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ top: 4, left: 7, right: 7, bottom: 20 })
    .scrollBar(BarState.Auto)
  }
}

function sameQueuedVersion(current: QueuedItem, original: QueuedItem): boolean {
  return original.id === current.id && original.queueOwner === current.queueOwner && current.placement === original.placement
    && original.attachmentRevision === current.attachmentRevision
    && current.text === original.text && current.editableText === original.editableText;
}

function queueBody(item: QueuedItem): string {
  const files = item.attachments;
  if (!files?.length || item.attachmentBody === undefined) { return item.text; }
  const body = item.attachmentBody;
  if (!body.trim() || (files.length === 1 && body.trim() === files[0].name)) { return ''; }
  return body;
}

function queueAttachmentKey(item: QueuedItem, index: number): string {
  return JSON.stringify([item.queueOwner, item.id, item.attachmentRevision, index]);
}

function queuePreviewable(item: QueuedItem, index: number): boolean {
  const file = item.attachments?.[index];
  return item.queueOwner !== undefined && item.attachmentRevision !== undefined &&
    file?.kind === 'image' && file.previewable === true;
}

const QUEUE_BATCH_BUSY: string = '\u0000steer-all';

@Component
export struct MobileQueuePanel {
  @Prop @Watch('onItemsChanged') items: QueuedItem[] = [];
  @Prop running: boolean = false;
  @Prop completedTurn: number = 0;
  perform: (operation: string, item: QueuedItem, text: string) => Promise<boolean> =
    (_operation: string, _item: QueuedItem, _text: string): Promise<boolean> => Promise.resolve(false);
  returnEdit: (item: QueuedItem, draft: string) => boolean =
    (_item: QueuedItem, _draft: string): boolean => false;
  loadThumbnail: (item: QueuedItem, index: number) => Promise<string> =
    (_item: QueuedItem, _index: number): Promise<string> => Promise.resolve('');
  @State private expandedThumbnail: string = '';
  @State private editItem: QueuedItem | undefined = undefined;
  @State private draft: string = '';
  @State private failed: boolean = false;
  @State private busy: string = '';
  private active: boolean = false;
  private returnBlocked: boolean = false;

  aboutToAppear(): void { this.active = true; }

  aboutToDisappear(): void { this.active = false; }

  private current(original: QueuedItem): boolean {
    return this.items.some((item: QueuedItem): boolean => sameQueuedVersion(item, original));
  }

  private async thumbnail(item: QueuedItem, index: number): Promise<string> {
    if (!this.active || !queuePreviewable(item, index) || !this.current(item)) { return ''; }
    const uri = await this.loadThumbnail(item, index);
    return this.active && this.current(item) && /^data:image\/(?:jpeg|png|gif|webp);base64,[A-Za-z0-9+/]/.test(uri)
      ? uri : '';
  }

  private toggleThumbnail(item: QueuedItem, index: number): void {
    if (!this.active || !queuePreviewable(item, index) || !this.current(item)) { return; }
    const key = queueAttachmentKey(item, index);
    this.expandedThumbnail = this.expandedThumbnail === key ? '' : key;
  }

  private startEdit(item: QueuedItem): void {
    if (this.busy || item.editableText === undefined || item.placement !== 'queued' || !this.current(item)) { return; }
    this.returnBlocked = false;
    this.failed = false;
    this.editItem = item;
    this.draft = item.editableText;
  }

  private closeEdit(): void {
    this.editItem = undefined;
    this.draft = '';
    this.failed = false;
  }

  private onItemsChanged(): void {
    const original: QueuedItem | undefined = this.editItem;
    if (!this.active || this.busy || this.returnBlocked || original === undefined) { return; }
    // 同一条消息被其他端改写时保留编辑内容；转为插话才算离开待发队列。
    if (this.items.some((item: QueuedItem): boolean => item.id === original.id && item.placement === 'queued')) {
      return;
    }
    if (!this.draft.trim() || this.draft === original.editableText) {
      this.closeEdit();
      return;
    }
    // 先锁定本次编辑，避免回填触发同步刷新。拒写时仍可在过期提示下复制。
    this.returnBlocked = true;
    if (this.returnEdit(original, this.draft)) {
      this.closeEdit();
    }
  }

  private async run(operation: string, item: QueuedItem): Promise<void> {
    if (!this.active || this.busy || !this.current(item) || (operation === 'steer' && !this.running)) { return; }
    if (operation === 'edit' && (item.editableText === undefined || !this.draft.trim() || this.draft === item.editableText)) {
      return;
    }
    this.busy = item.id;
    this.failed = false;
    try {
      const ok: boolean = await this.perform(operation, item, operation === 'edit' ? this.draft : '');
      if (!this.active) { return; }
      if (ok) {
        this.closeEdit();
      } else {
        this.failed = true;
      }
    } catch (e) {
      if (this.active) { this.failed = true; }
    } finally {
      if (this.active) {
        this.busy = '';
        // 队列更新可能早于保存回执。成功时编辑已关闭，失败时再检查是否已离队。
        this.onItemsChanged();
      }
    }
  }

  private queuedCount(): number {
    return this.items.filter((item: QueuedItem): boolean => item.placement === 'queued').length;
  }

  private async steerAll(): Promise<void> {
    const batch: QueuedItem[] = this.items.filter((item: QueuedItem): boolean => item.placement === 'queued');
    if (!this.active || this.busy || this.editItem !== undefined || !this.running || batch.length < 2) { return; }
    const turn: number = this.completedTurn;
    this.busy = QUEUE_BATCH_BUSY;
    this.failed = false;
    try {
      for (const item of batch) {
        if (!this.active || !this.running || this.completedTurn !== turn || !this.current(item)) {
          if (this.active) { this.failed = true; }
          return;
        }
        const ok: boolean = await this.perform('steer', item, '');
        if (!ok) {
          if (this.active) { this.failed = true; }
          return;
        }
        if (!this.active || !this.running || this.completedTurn !== turn) {
          if (this.active) { this.failed = true; }
          return;
        }
      }
    } catch (e) {
      if (this.active) { this.failed = true; }
    } finally {
      if (this.active) {
        this.busy = '';
        this.onItemsChanged();
      }
    }
  }

  private confirmRemove(item: QueuedItem): void {
    const names: string[] = [];
    for (const file of item.attachments ?? []) {
      if (file.name) { names.push(maskedDisplay(file.name)); }
    }
    const text = maskedDisplay(queueBody(item));
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_queue_remove_ask'),
      message: names.length ? [text, names.join('、')].filter((line: string): boolean => !!line).join('\n') :
        maskedDisplay(item.text),
      primaryButton: { value: $r('app.string.mobile_queue_cancel'), action: (): void => {} },
      secondaryButton: {
        value: $r('app.string.mobile_queue_remove'), fontColor: Light.DANGER,
        action: (): void => { this.run('remove', item); }
      }
    });
  }

  @Builder
  Editor(item: QueuedItem) {
    Column({ space: 12 }) {
      TextArea({ text: this.draft, placeholder: $r('app.string.mobile_queue_edit') })
        .fontSize(15)
        .lineHeight(23)
        .fontColor(Light.TEXT)
        .backgroundColor(Light.PRESS_BG)
        .borderRadius(17)
        .padding(14)
        .width('100%')
        .layoutWeight(1)
        .enabled(!this.busy)
        .onChange((value: string): void => { this.draft = value; })
      if (!this.current(item)) {
        Text($r('app.string.mobile_queue_stale'))
          .fontSize(13)
          .fontColor(Light.WARNING)
          .width('100%')
      }
      MobileSheetActions({ actionHeight: 46 }) {
        Row({ space: 10 }) {
          Button($r('app.string.mobile_queue_cancel'))
            .layoutWeight(1).height(46).fontColor(Light.TEXT).backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => { this.closeEdit(); })
          if (this.current(item)) {
            Button($r('app.string.mobile_queue_save'))
              .layoutWeight(1).height(46).fontColor(immersiveMaterialSupported() ? Color.White : Light.ON_ACCENT).backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
              .systemMaterial(actionButtonMaterial(accentTint()))
              .enabled(this.draft.trim().length > 0 && this.draft !== item.editableText)
              .onClick((): void => { this.run('edit', item); })
          } else {
            Button($r('app.string.mobile_queue_copy'))
              .layoutWeight(1).height(46).fontColor(Light.ACCENT).backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT_SOFT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .onClick((): void => { copyMobileText(this.getUIContext(), this.draft); })
          }
        }
        .width('100%')
        .enabled(!this.busy)
      }
    }
    .width('100%')
    .layoutWeight(1)
  }

  @Builder
  QueueAttachment(item: QueuedItem, file: MessageAttachment, index: number) {
    Row({ space: 10 }) {
      if (queuePreviewable(item, index)) {
        MobileThumbnail({
          identity: queueAttachmentKey(item, index),
          aspect: file.imageAspect ?? 1,
          widthVp: this.expandedThumbnail === queueAttachmentKey(item, index) ? 184 : 54,
          heightVp: this.expandedThumbnail === queueAttachmentKey(item, index) ? 220 : 54,
          load: (): Promise<string> => this.thumbnail(item, index),
          onOpen: (): void => { this.toggleThumbnail(item, index); }
        })
        .accessibilityDescription(this.expandedThumbnail === queueAttachmentKey(item, index)
          ? $r('app.string.mobile_queue_picture_collapse') : $r('app.string.mobile_queue_picture_expand'))
      } else {
        Image(fileArtwork(file.name, false, file.kind === 'image'))
          .width(32).height(32).objectFit(ImageFit.Contain)
      }
      Column({ space: 3 }) {
        Text(file.name ? maskedDisplay(file.name) : file.kind === 'image'
          ? $r('app.string.mobile_message_image') : $r('app.string.mobile_message_file'))
          .fontSize(14).fontColor(Light.TEXT).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (file.bytes >= 0) {
          Text(formatBytes(file.bytes)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
    }.width('100%').constraintSize({ minHeight: 44 }).padding({ right: 6 })
  }

  @Builder
  QueueItem(item: QueuedItem) {
    Column({ space: 7 }) {
      Row({ space: 4 }) {
        Text(item.placement === 'steering' ? $r('app.string.mobile_queue_steering') : $r('app.string.mobile_queue_pending'))
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor(Light.ACCENT)
        Blank()
        if (this.busy === item.id) {
          LoadingProgress().width(20).height(20).color(Light.ACCENT)
        } else {
          if (item.placement === 'queued' && item.editableText !== undefined) {
            Button($r('app.string.mobile_queue_edit')).height(38).fontSize(13).fontColor(Light.TEXT)
              .padding({ left: 10, right: 10 }).backgroundColor(Color.Transparent)
              .onClick((): void => { this.startEdit(item); })
          }
          if (item.placement === 'queued' && this.running) {
            Button($r('app.string.mobile_queue_steer')).height(38).fontSize(13).fontColor(Light.ACCENT)
              .padding({ left: 10, right: 10 }).backgroundColor(Light.ACCENT_SOFT)
              .onClick((): void => { this.run('steer', item); })
          }
          Button($r('app.string.mobile_queue_remove')).height(38).fontSize(13).fontColor(Light.DANGER)
            .padding({ left: 10, right: 10 }).backgroundColor(Color.Transparent)
            .onClick((): void => { this.confirmRemove(item); })
        }
      }
      .width('100%')
      if (queueBody(item)) {
        Text(queueBody(item))
          .fontSize(15)
          .lineHeight(22)
          .width('100%')
          .fontColor(Light.TEXT)
          .copyOption(CopyOptions.LocalDevice)
      }
      ForEach(item.attachments ?? [], (file: MessageAttachment, index: number) => {
        this.QueueAttachment(item, file, index)
      }, (_file: MessageAttachment, index: number): string => queueAttachmentKey(item, index))
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 13, right: 8, top: 5, bottom: 14 })
    .borderRadius(16)
    .backgroundColor(Light.PRESS_BG)
    .enabled(!this.busy)
  }

  build() {
    Column({ space: 10 }) {
      if (this.failed) {
        Text($r('app.string.mobile_queue_failed')).fontSize(13).fontColor(Light.DANGER).width('100%')
      }
      if (this.editItem !== undefined) {
        this.Editor(this.editItem)
      } else if (this.items.length > 0) {
        List({ space: 8 }) {
          ForEach(this.items, (item: QueuedItem) => {
            ListItem() {
              this.QueueItem(item)
            }
          }, (item: QueuedItem) => JSON.stringify([item.queueOwner, item.id, item.placement, item.text,
            item.editableText, item.attachmentRevision]))
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Auto)
      } else {
        Text($r('app.string.mobile_queue_empty')).fontColor(Light.TEXT_SECONDARY).fontSize(14).layoutWeight(1)
      }
      if (this.editItem === undefined && this.running && this.queuedCount() >= 2) {
        MobileSheetActions({ actionHeight: 46 }) {
          Button() {
            if (this.busy === QUEUE_BATCH_BUSY) {
              LoadingProgress().width(20).height(20).color(Color.White)
            } else {
              Text($r('app.string.mobile_queue_steer_all'))
                .fontSize(15).fontWeight(600).fontColor(Color.White)
            }
          }
          .width('100%')
          .height(46)
          .padding(0)
          .enabled(!this.busy)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .onClick((): void => { this.steerAll(); })
        }
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 16, right: 16, bottom: 17 })
  }
}
