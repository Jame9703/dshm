import { getArray, getString, parseJson } from 'connection';

export enum DesktopArchiveFilter {
  HIDE = 'default',
  ALL = 'show',
  ONLY = 'only'
}

export interface DesktopArchiveActivity {
  kind: string;
  names: string[];
}

export interface DesktopArchiveRequest {
  id: string;
  title: string;
  activity: DesktopArchiveActivity[];
}

export interface DesktopArchiveNotice {
  id: string;
  stopped: boolean;
}

export function desktopArchiveActivity(details: string, sessionId: string): DesktopArchiveActivity[] {
  const value = parseJson(details);
  if (getString(value, 'sessionId') !== sessionId) { return []; }
  const activity: DesktopArchiveActivity[] = [];
  for (const entry of getArray(value, 'activity') ?? []) {
    const kind = getString(entry, 'kind') ?? '';
    if (!kind) { continue; }
    const names: string[] = [];
    for (const item of getArray(entry, 'items') ?? []) {
      names.push(getString(item, 'label') || getString(item, 'id') || '未命名');
    }
    activity.push({ kind: kind, names: names });
  }
  return activity;
}

@Component
export struct DesktopArchiveDialog {
  @Prop title: string = '';
  @Prop activity: DesktopArchiveActivity[] = [];
  @Prop busy: boolean = false;
  @Prop problem: string = '';
  onConfirm: () => void = (): void => {};
  onClose: () => void = (): void => {};

  /** Copy follows the app language, so the label stays a Resource instead of a resolved string. */
  private activityLabel(row: DesktopArchiveActivity): ResourceStr {
    const count = row.names.length;
    const names = row.names.join(', ');
    if (row.kind === 'turn') { return $r('app.string.desktop_archive_activity_turn'); }
    if (row.kind === 'subagent') { return $r('app.string.desktop_archive_activity_subagent', count, names); }
    if (row.kind === 'job') { return $r('app.string.desktop_archive_activity_job', count, names); }
    if (row.kind === 'schedule') { return $r('app.string.desktop_archive_activity_schedule', count, names); }
    return count > 0 ? $r('app.string.desktop_archive_activity_other', count, row.kind) :
      $r('app.string.desktop_archive_activity_other_plain', row.kind);
  }

  build() {
    Column({ space: 20 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_archive_title')).key('desktopArchiveDialogTitle').fontSize(16).lineHeight(24)
          .fontWeight(FontWeight.Medium)
          .fontColor($r('sys.color.font_primary')).layoutWeight(1)
        Button({ type: ButtonType.Circle, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14).supportSvg2(true).accessibilityLevel('no')
        }.width(28).height(28).padding(0).borderRadius(8).accessibilityText($r('app.string.a11y_close_session_archive')).enabled(!this.busy).onClick(this.onClose)
      }.width('100%')
      Text($r('app.string.desktop_archive_body', this.title))
        .fontSize(14).lineHeight(22).fontColor($r('sys.color.font_primary')).width('100%')
      if (this.activity.length > 0) {
        Scroll() {
          // WebUI WorkspaceBrowser.module.css `.archiveActivity`：`<ul>` 式缩进 18、
          // 13/20 label-primary、下边距 8；不再画 5px 圆点。
          Column() {
            ForEach(this.activity, (row: DesktopArchiveActivity) => {
              Text(this.activityLabel(row)).fontSize(13).lineHeight(20)
                .fontColor($r('sys.color.font_primary')).width('100%')
            }, (row: DesktopArchiveActivity, index: number): string => row.kind + ':' + index)
          }.width('100%').padding({ left: 18 }).margin({ bottom: 8 })
        }.width('100%').constraintSize({ maxHeight: 160 }).accessibilityDescription($r('app.string.desktop_archive_pending'))
      }
      if (this.busy || this.problem) {
        Text(this.busy ? $r('app.string.desktop_archive_busy') : this.problem).fontSize(13).width('100%')
          .fontColor(this.busy ? $r('sys.color.font_secondary') : $r('sys.color.warning'))
      }
      Row({ space: 8 }) {
        Button($r('app.string.desktop_common_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL }).key('desktopArchiveCancel')
          .enabled(!this.busy).onClick(this.onClose)
        // WebUI Modal 的 footer 危险动作是 outline 描边红字，不是实底红。
        Button($r('app.string.desktop_archive_confirm'), { buttonStyle: ButtonStyleMode.NORMAL })
          .key('desktopArchiveConfirm').enabled(!this.busy).onClick(this.onConfirm)
          .backgroundColor(Color.Transparent).fontColor($r('app.color.workspace_status_error'))
          .border({ width: 0.5, color: $r('app.color.workspace_status_error'), radius: 12 })
      }.width('100%').justifyContent(FlexAlign.End)
    }.padding({ left: 24, right: 24, top: 22, bottom: 24 }).width('100%').alignItems(HorizontalAlign.Start)
  }
}
