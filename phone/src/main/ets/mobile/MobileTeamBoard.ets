/**
 * 团队协作面板：主屏仅保留协作开关、用量说明与共享任务列表；详情只读展示任务描述、依赖与写入范围。
 * 任务数据只通过 board 读取，不写入任务；协作开关变更交给父组件处理。
 * 子页（teamTask）沿用 MobileSchedulePanel 的弹簧位移动画，返回由父组件将 page 置空。
 */
import { curves } from '@kit.ArkUI';
import type { TeamBoard, TeamTask } from 'appstate';
import { MobileSheetActions } from './MobileSheetActions';
import { localized, toggleSystemMaterial, actionButtonMaterial, immersiveMaterialSupported } from 'platform';
import { Light, neutralTint, neutralText, dangerTint } from './MobileTheme';
import { maskedDisplay } from './MobileSecretDisplay';

const PAGE_DETAIL: string = 'teamTask';

interface TeamDependencyRow {
  id: string;
  label: string;
  status: string;
  known: boolean;
}

@Component
export struct MobileTeamBoard {
  @Prop @Watch('onBoardChanged') board: TeamBoard = { enabled: false, tasks: [], failure: '' };
  @Prop writable: boolean = false;
  @Prop busy: boolean = false;
  @Prop error: boolean = false;
  @Link page: string;
  @Link taskTitle: string;
  onChange: (enabled: boolean) => void = (_enabled: boolean): void => {};

  @State private selectedId: string = '';

  private onBoardChanged(): void {
    if (!this.board.enabled) { this.page = ''; return; }
    if (this.page === PAGE_DETAIL) {
      const task = this.selectedTask();
      if (task) { this.taskTitle = this.subjectLabel(task); }
      else { this.page = ''; }
    }
  }

  private requestToggle(): void {
    if (this.busy || !this.writable || this.page.length) { return; }
    if (this.board.enabled) { this.page = 'teamDisable'; }
    else { this.onChange(true); }
  }

  @Builder
  DisablePage() {
    Column() {
      Text($r('app.string.mobile_team_disable_message'))
        .width('100%').fontSize(15).lineHeight(22).fontColor(Light.TEXT_SECONDARY)
      Blank()
      MobileSheetActions({ actionHeight: 44 }) {
        Row({ space: 10 }) {
          Button($r('app.string.mobile_team_cancel')).height(44).layoutWeight(1)
            .fontSize(15).fontColor(neutralText())
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
            .systemMaterial(actionButtonMaterial(neutralTint()))
            .onClick((): void => { this.page = ''; })
          Button($r('app.string.mobile_team_disable_confirm')).height(44).layoutWeight(1)
            .fontSize(15).fontColor(Color.White)
            .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.DANGER)
            .systemMaterial(actionButtonMaterial(dangerTint()))
            .enabled(this.writable && !this.busy)
            .onClick((): void => {
              if (this.page !== 'teamDisable' || !this.board.enabled || this.busy || !this.writable) { return; }
              this.page = '';
              this.onChange(false);
            })
        }.width('100%')
      }
    }.width('100%').height('100%').padding({ left: 18, right: 18, bottom: 14 })
  }

  private subjectLabel(task: TeamTask): string {
    const raw: string = task.subject.trim().length > 0 ? task.subject : task.id;
    return maskedDisplay(raw);
  }

  private ownerLabel(task: TeamTask): string {
    if (task.ownerName === 'lead') { return localized(getContext(this), $r('app.string.mobile_team_lead')); }
    if (task.ownerName.trim().length > 0) { return maskedDisplay(task.ownerName); }
    if (task.ownerId.trim().length > 0) { return maskedDisplay(task.ownerId); }
    return '';
  }

  private isBlocked(task: TeamTask): boolean {
    return task.status === 'pending' && !task.ready;
  }

  private blockedLabel(task: TeamTask): Resource {
    if (task.blockedBy.length > 0) {
      return $r('app.string.mobile_team_blocked_count', task.blockedBy.length);
    }
    return $r('app.string.mobile_team_blocked');
  }

  private statusLabel(status: string): ResourceStr {
    switch (status) {
      case 'pending': return $r('app.string.mobile_team_status_pending');
      case 'in_progress': return $r('app.string.mobile_team_status_in_progress');
      case 'completed': return $r('app.string.mobile_team_status_completed');
      case 'deleted': return $r('app.string.mobile_team_status_deleted');
      default: return maskedDisplay(status);
    }
  }

  private statusColor(status: string): string {
    if (status === 'in_progress') { return Light.ACCENT; }
    if (status === 'completed') { return Light.SUCCESS; }
    if (status === 'deleted') { return Light.DANGER; }
    return Light.TEXT_SECONDARY;
  }

  private taskKey(task: TeamTask): string {
    return task.id + ':' + String(task.revision) + ':' + task.status + ':' + (task.ready ? '1' : '0') +
      ':' + task.subject + ':' + task.ownerName + ':' + String(task.blockedBy.length) +
      ':' + String(task.writeScopes.length) + ':' + String(task.writeScopeWarnings.length);
  }

  private findTask(id: string): TeamTask | undefined {
    for (let i = 0; i < this.board.tasks.length; i++) {
      if (this.board.tasks[i].id === id) { return this.board.tasks[i]; }
    }
    return undefined;
  }

  private selectedTask(): TeamTask | undefined {
    for (let i = 0; i < this.board.tasks.length; i++) {
      if (this.board.tasks[i].id === this.selectedId) { return this.board.tasks[i]; }
    }
    return undefined;
  }

  private selectedTasks(): TeamTask[] {
    const task: TeamTask | undefined = this.selectedTask();
    return task ? [task] : [];
  }

  private dependencyRows(task: TeamTask): TeamDependencyRow[] {
    const rows: TeamDependencyRow[] = [];
    for (let i = 0; i < task.blockedBy.length; i++) {
      const raw: string = task.blockedBy[i];
      const dep: TeamTask | undefined = this.findTask(raw);
      rows.push({
        id: raw,
        label: dep ? this.subjectLabel(dep) : maskedDisplay(raw),
        status: dep ? dep.status : '',
        known: dep !== undefined
      });
    }
    return rows;
  }

  private openTask(task: TeamTask): void {
    if (this.page || !this.findTask(task.id)) { return; }
    this.selectedId = task.id;
    this.taskTitle = this.subjectLabel(task);
    this.page = PAGE_DETAIL;
  }

  @Builder
  SwitchRow() {
    Row({ space: 12 }) {
      Column({ space: 4 }) {
        Text($r('app.string.mobile_team_switch'))
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text($r('app.string.mobile_team_usage'))
          .fontSize(12).lineHeight(18).fontColor(Light.TEXT_SECONDARY)
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start)
      if (this.busy) {
        LoadingProgress().width(20).height(20).color(Light.ACCENT)
      }
      Toggle({ type: ToggleType.Switch, isOn: this.board.enabled })
        .enabled(!this.busy && this.writable)
        .systemMaterial(toggleSystemMaterial())
        .hitTestBehavior(HitTestMode.None)
        .accessibilityText($r('app.string.mobile_team_switch'))
    }
    .width('100%')
    .padding({ left: 14, right: 10, top: 12, bottom: 12 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityChecked(this.board.enabled)
    .onClick((): void => { this.requestToggle(); })
  }

  @Builder
  TaskRow(task: TeamTask) {
    Row({ space: 8 }) {
      Column({ space: 5 }) {
        Text(this.subjectLabel(task))
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor(Light.TEXT)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
        Row({ space: 8 }) {
          Text(this.statusLabel(task.status)).fontSize(12).fontColor(this.statusColor(task.status))
          if (this.ownerLabel(task).length > 0) {
            Text(this.ownerLabel(task)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
          } else {
            Text($r('app.string.mobile_team_unassigned')).fontSize(12).fontColor(Light.TEXT_TERTIARY)
              .maxLines(1).layoutWeight(1)
          }
          if (this.isBlocked(task)) {
            Text(this.blockedLabel(task)).fontSize(12).fontColor(Light.WARNING)
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.width('100%')
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(14).fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .padding({ left: 14, right: 12, top: 11, bottom: 11 })
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .accessibilityGroup(true)
    .accessibilityText(this.subjectLabel(task))
    .onClick((): void => { this.openTask(task); })
  }

  @Builder
  MainPage() {
    Column() {
      Scroll() {
        Column({ space: 10 }) {
          this.SwitchRow()
          if (this.error) {
            Text($r('app.string.mobile_team_error')).fontSize(13).lineHeight(19).fontColor(Light.DANGER)
              .width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
              .borderRadius(12).backgroundColor(Light.DANGER_SOFT)
          }
          if (maskedDisplay(this.board.failure).length > 0) {
            Column({ space: 4 }) {
              Text($r('app.string.mobile_team_failure')).fontSize(13).fontWeight(FontWeight.Medium)
                .fontColor(Light.WARNING).width('100%')
              Text(maskedDisplay(this.board.failure)).fontSize(12).lineHeight(18)
                .fontColor(Light.TEXT_SECONDARY).maxLines(4)
                .textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
            }
            .width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
            .borderRadius(12).backgroundColor(Light.WARNING_SOFT)
          }
          if (this.board.enabled && this.board.tasks.length > 0) {
            ForEach(this.board.tasks, (task: TeamTask) => {
              this.TaskRow(task)
            }, (task: TeamTask): string => this.taskKey(task))
          }
        }
        .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 2, bottom: 10 })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
    }
    .width('100%').height('100%').padding({ left: 16, right: 16, bottom: 14 })
  }

  @Builder
  InfoRow(label: Resource, value: ResourceStr) {
    Row({ space: 10 }) {
      Text(label).fontSize(13).fontColor(Light.TEXT_SECONDARY)
      Text(value).fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
        .textAlign(TextAlign.End).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
  }

  @Builder
  DetailBody(task: TeamTask) {
    Column() {
      Scroll() {
        Column({ space: 10 }) {
          if (task.description.trim().length > 0) {
            Text(maskedDisplay(task.description)).fontSize(14).lineHeight(21).fontColor(Light.TEXT)
              .copyOption(CopyOptions.LocalDevice).width('100%')
          }
          Column({ space: 0 }) {
            this.InfoRow($r('app.string.mobile_team_owner'),
              this.ownerLabel(task).length > 0 ? this.ownerLabel(task) : $r('app.string.mobile_team_unassigned'))
            Divider().strokeWidth(0.5).color(Light.HAIRLINE).margin({ left: 12, right: 12 })
            this.InfoRow($r('app.string.mobile_team_status_label'), this.statusLabel(task.status))
            if (task.status === 'pending') {
              Divider().strokeWidth(0.5).color(Light.HAIRLINE).margin({ left: 12, right: 12 })
              Row({ space: 10 }) {
                Text($r('app.string.mobile_team_ready_label')).fontSize(13).fontColor(Light.TEXT_SECONDARY)
                Text(task.ready ? $r('app.string.mobile_team_ready') : $r('app.string.mobile_team_waiting'))
                  .fontSize(13).fontColor(task.ready ? Light.SUCCESS : Light.WARNING)
                  .layoutWeight(1).textAlign(TextAlign.End)
              }.width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
            }
          }
          .width('100%').borderRadius(14).backgroundColor(Light.SURFACE_ALT)
          .border({ width: 0.5, color: Light.TILE_BORDER })

          if (task.blockedBy.length > 0) {
            Text($r('app.string.mobile_team_dependencies')).fontSize(13).fontColor(Light.TEXT_SECONDARY).width('100%')
            Column({ space: 6 }) {
              ForEach(this.dependencyRows(task), (row: TeamDependencyRow) => {
                Row({ space: 8 }) {
                  Text(row.label).fontSize(13).fontColor(Light.TEXT).layoutWeight(1)
                    .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
                  if (row.known) {
                    Text(this.statusLabel(row.status)).fontSize(12).fontColor(this.statusColor(row.status))
                  } else {
                    Text($r('app.string.mobile_team_dependency_missing')).fontSize(12)
                      .fontColor(Light.TEXT_TERTIARY)
                  }
                }
                .width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
                .borderRadius(12).backgroundColor(Light.SURFACE_ALT)
              }, (row: TeamDependencyRow): string => row.id + ':' + row.label + ':' + row.status)
            }.width('100%')
          }

          if (task.writeScopes.length > 0) {
            Text($r('app.string.mobile_team_write_scopes')).fontSize(13).fontColor(Light.TEXT_SECONDARY).width('100%')
            Column({ space: 6 }) {
              ForEach(task.writeScopes, (scope: string, index: number) => {
                Text(maskedDisplay(scope)).fontSize(13).fontColor(Light.TEXT).width('100%')
                  .copyOption(CopyOptions.LocalDevice)
              }, (_scope: string, index: number): string => String(task.revision) + ':' + String(index))
            }.width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
            .borderRadius(12).backgroundColor(Light.SURFACE_ALT)
          }

          if (task.writeScopeWarnings.length > 0) {
            Text($r('app.string.mobile_team_warnings')).fontSize(13).fontColor(Light.WARNING).width('100%')
            Column({ space: 4 }) {
              ForEach(task.writeScopeWarnings, (warning: string, index: number) => {
                Text(maskedDisplay(warning)).fontSize(13).lineHeight(19).fontColor(Light.WARNING).width('100%')
              }, (_warning: string, index: number): string => String(task.revision) + ':' + String(index))
            }.width('100%').padding({ left: 12, right: 12, top: 9, bottom: 9 })
            .borderRadius(12).backgroundColor(Light.WARNING_SOFT)
          }

        }
        .width('100%').alignItems(HorizontalAlign.Start).padding({ top: 2, bottom: 10 })
      }
      .layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
    }
    .width('100%').height('100%').padding({ left: 16, right: 16, bottom: 14 })
  }

  @Builder
  DetailPage() {
    ForEach(this.selectedTasks(), (task: TeamTask) => {
      this.DetailBody(task)
    }, (task: TeamTask): string => this.taskKey(task))
    if (this.selectedTasks().length === 0) {
      Column() {
        Text($r('app.string.mobile_team_detail_gone')).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      }
      .width('100%').height('100%').justifyContent(FlexAlign.Center)
      .padding({ left: 16, right: 16, bottom: 14 })
    }
  }

  build() {
    Stack({ alignContent: Alignment.TopStart }) {
      Column() {
        this.MainPage()
      }
      .width('100%').height('100%')
      .translate({ x: this.page.length > 0 ? '-28%' : '0%' })
      .scale({ x: this.page.length > 0 ? 0.96 : 1, y: this.page.length > 0 ? 0.96 : 1 })
      .opacity(this.page.length > 0 ? 0 : 1)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.page.length > 0 ? HitTestMode.BLOCK_DESCENDANTS : HitTestMode.Default)
      .enabled(this.page.length === 0)

      Column() {
        if (this.page === 'teamDisable') { this.DisablePage() } else { this.DetailPage() }
      }
      .width('100%').height('100%')
      .translate({ x: this.page.length > 0 ? '0%' : '28%' })
      .scale({ x: this.page.length > 0 ? 1 : 0.96, y: this.page.length > 0 ? 1 : 0.96 })
      .opacity(this.page.length > 0 ? 1 : 0)
      .animation({ duration: 380, curve: curves.springMotion(0.34, 0.86) })
      .hitTestBehavior(this.page.length > 0 ? HitTestMode.Default : HitTestMode.None)
      .enabled(this.page.length > 0)
    }
    .width('100%').layoutWeight(1).clip(true)
  }
}
