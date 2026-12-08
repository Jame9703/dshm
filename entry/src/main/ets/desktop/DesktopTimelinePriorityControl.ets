import { controlMaterial, dialogMaterial } from 'platform';
import { TIMELINE_PRIORITIES } from './DesktopTimelineActions';

@Component
export struct DesktopTimelinePriorityControl {
  @Prop current: string = '';
  @Prop own: string = '';
  @Prop inherited: string = '';
  @Prop allowed: boolean = false;
  onSelect: (priority: string | null) => void = (): void => {};

  private currentLabel(): string {
    return this.current || this.getUIContext().getHostContext()?.resourceManager.getStringSync(
      $r('app.string.desktop_timeline_priority_none').id) || '';
  }

  private description(priority: string): Resource {
    if (priority === 'P0') { return $r('app.string.desktop_timeline_priority_p0'); }
    if (priority === 'P1') { return $r('app.string.desktop_timeline_priority_p1'); }
    if (priority === 'P2') { return $r('app.string.desktop_timeline_priority_p2'); }
    return $r('app.string.desktop_timeline_priority_p3');
  }

  private tone(): Resource {
    if (this.current === 'P0') { return $r('app.color.workspace_status_error'); }
    if (this.current === 'P1') { return $r('sys.color.warning'); }
    if (this.current === 'P2') { return $r('sys.color.brand'); }
    return $r('sys.color.font_secondary');
  }

  private describeText(priority: string): string {
    return this.getUIContext().getHostContext()?.resourceManager.getStringSync(this.description(priority).id) ?? '';
  }

  /** SelectOption 没有 labelInfo 副标题位：把副标题拼进选项文本（触发器仍只显示 currentLabel()）。 */
  private optionText(priority: string): string {
    const detail = this.describeText(priority);
    return detail ? priority + ' · ' + detail : priority;
  }

  private priorityOptions(): SelectOption[] {
    const options: SelectOption[] = TIMELINE_PRIORITIES.map((priority: string): SelectOption => {
      return { value: this.optionText(priority),
        icon: this.own === priority ? $r('app.media.dsh_dock_check') : undefined };
    });
    options.push({ value: this.inherited ?
      $r('app.string.desktop_timeline_priority_inherit', this.inherited) :
      $r('app.string.desktop_timeline_priority_none'),
      icon: !this.own ? $r('app.media.dsh_dock_check') : undefined });
    return options;
  }

  /** 「继承」项排在四项之后。 */
  private priorityIndex(): number {
    const index = this.own ? TIMELINE_PRIORITIES.indexOf(this.own) : -1;
    return index < 0 ? TIMELINE_PRIORITIES.length : index;
  }

  private choosePriority(index: number): void {
    if (index >= 0 && index < TIMELINE_PRIORITIES.length) { this.onSelect(TIMELINE_PRIORITIES[index]); }
    else if (index === TIMELINE_PRIORITIES.length) { this.onSelect(null); }
  }

  build() {
    Row({ space: 4 }) {
      Image($r('app.media.dsh_queue_queue_outline')).width(16).height(16).supportSvg2(true).accessibilityLevel('no')
      Text($r('app.string.desktop_timeline_priority_label')).fontSize(12)
      Select(this.priorityOptions())
        .key('desktopTimelineTaskPriority')
        .selected(this.priorityIndex())
        .value(this.currentLabel())
        .font({ size: 12 })
        .fontColor(this.tone())
        .height(30)
        .enabled(this.allowed)
        .accessibilityText($r('app.string.desktop_timeline_priority_value', this.currentLabel()))
        .accessibilityDescription($r('app.string.desktop_timeline_priority_hint'))
        .systemMaterial(controlMaterial())
        .menuSystemMaterial(dialogMaterial())
        .onSelect((index: number, _value: string): void => { this.choosePriority(index); })
    }.bindTips($r('app.string.desktop_timeline_priority_hint'), { appearingTime: 480, enableArrow: false,
      systemMaterial: dialogMaterial() })
  }
}
