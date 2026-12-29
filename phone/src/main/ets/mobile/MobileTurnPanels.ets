/** 当前轮次的事项以及用户主动查看的发送队列。 */
import { MobileSheetActions } from './MobileSheetActions';
import type { QueuedItem, TurnTodo } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralTint } from './MobileTheme';
import { copyMobileText } from './MarkdownView';

export function todoSummary(todos: TurnTodo[]): string {
  let done: number = 0;
  let active: string = '';
  for (const item of todos) {
    if (item.status === 'completed') {
      done++;
    } else if (!active && item.status === 'in_progress') {
      active = item.content;
    }
  }
  const progress: string = done + '/' + todos.length;
  return active ? progress + '  ' + active : progress;
}

@Component
export struct MobileTodoPanel {
  @Prop todos: TurnTodo[] = [];

  build() {
    List({ space: 4 }) {
      ForEach(this.todos, (item: TurnTodo) => {
        ListItem() {
          Row({ space: 12 }) {
            if (item.status === 'completed') {
              SymbolGlyph($r('sys.symbol.checkmark_circle')).fontSize(20).fontColor([Light.SUCCESS])
            } else {
              Circle().width(17).height(17)
                .strokeWidth(item.status === 'in_progress' ? 3 : 1.5)
                .stroke(item.status === 'in_progress' ? Light.ACCENT : Light.TEXT_TERTIARY)
                .fill(item.status === 'in_progress' ? Light.ACCENT_SOFT : Color.Transparent)
            }
            Text(item.content)
              .layoutWeight(1)
              .fontSize(15)
              .lineHeight(22)
              .fontColor(item.status === 'completed' ? Light.TEXT_SECONDARY : Light.TEXT)
              .copyOption(CopyOptions.LocalDevice)
            if (item.status === 'in_progress') {
              Text($r('app.string.mobile_task_active')).fontSize(12).fontColor(Light.ACCENT)
            }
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
    && current.text === original.text && current.editableText === original.editableText;
}

@Component
export struct MobileQueuePanel {
  @Prop @Watch('onItemsChanged') items: QueuedItem[] = [];
  @Prop running: boolean = false;
  perform: (operation: string, item: QueuedItem, text: string) => Promise<boolean> =
    (_operation: string, _item: QueuedItem, _text: string): Promise<boolean> => Promise.resolve(false);
  returnEdit: (item: QueuedItem, draft: string) => boolean =
    (_item: QueuedItem, _draft: string): boolean => false;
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

  private confirmRemove(item: QueuedItem): void {
    this.getUIContext().showAlertDialog({
      title: $r('app.string.mobile_queue_remove_ask'),
      message: item.text,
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
      Text(item.text)
        .fontSize(15)
        .lineHeight(22)
        .width('100%')
        .fontColor(Light.TEXT)
        .copyOption(CopyOptions.LocalDevice)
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
          }, (item: QueuedItem) => JSON.stringify([item.queueOwner, item.id, item.placement, item.text, item.editableText]))
        }
        .width('100%')
        .layoutWeight(1)
        .scrollBar(BarState.Auto)
      } else {
        Text($r('app.string.mobile_queue_empty')).fontColor(Light.TEXT_SECONDARY).fontSize(14).layoutWeight(1)
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 16, right: 16, bottom: 17 })
  }
}
