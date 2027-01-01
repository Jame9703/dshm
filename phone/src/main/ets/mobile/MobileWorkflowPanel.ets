/**
 * 手机原生壁 · 消息页工作流运行卡片。
 * 对齐 .52 WorkflowRunPanel：按阶段分组展示成员、状态计数与已知子会话入口；
 * 展开状态按 advanceDisclosureState 对齐，运行或异常默认展开，转为完成后非手动展开自动收起，
 * 用户手动展开的工作流或阶段保持展开直到手动收起。
 * 单层内联卡片，复用现有 WebUiIcon 与主题色，无额外动效。
 */
import type { WorkflowInfo, WorkflowMember } from 'appstate';
import { localizedOr } from 'platform';
import { Light } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

class WorkflowPhaseView {
  key: string = '';
  phase: string = '';
  hasPhase: boolean = false;
  members: WorkflowMember[] = [];
  running: number = 0;
  completed: number = 0;
  failed: number = 0;
  cancelled: number = 0;
  interrupted: number = 0;
  mode: string = 'clean';
  open: boolean = false;
  pendingCleanCollapse: boolean = false;
  userOpen: boolean = false;
  version: number = 0;
}

class WorkflowDisclosure {
  mode: string = 'clean';
  activityCount: number = 0;
  open: boolean = false;
  pendingCleanCollapse: boolean = false;
  userOpen: boolean = false;
}

export class WorkflowPanelTransition {
  id: string = '';
  run: WorkflowDisclosure = new WorkflowDisclosure();
  phases: WorkflowPhaseView[] = [];
}

function abnormalStatus(status: string): boolean {
  return status === 'failed' || status === 'cancelled' || status === 'interrupted';
}

function phaseKeyOf(member: WorkflowMember): string {
  const phase: string | undefined = member.phase;
  if (phase === undefined) {
    return 'missing';
  }
  return 'value:' + phase.length + ':' + phase;
}

function addStatusCount(view: WorkflowPhaseView, status: string): void {
  if (status === 'running') {
    view.running++;
  } else if (status === 'completed') {
    view.completed++;
  } else if (status === 'failed') {
    view.failed++;
  } else if (status === 'cancelled') {
    view.cancelled++;
  } else if (status === 'interrupted') {
    view.interrupted++;
  }
}

function phaseModeOf(view: WorkflowPhaseView): string {
  if (view.failed > 0 || view.cancelled > 0 || view.interrupted > 0) {
    return 'abnormal';
  }
  return view.running > 0 ? 'running' : 'clean';
}

function buildPhases(info: WorkflowInfo): WorkflowPhaseView[] {
  const out: WorkflowPhaseView[] = [];
  for (let i: number = 0; i < info.members.length; i++) {
    const member: WorkflowMember = info.members[i];
    const key: string = phaseKeyOf(member);
    let view: WorkflowPhaseView | undefined = undefined;
    for (let j: number = 0; j < out.length; j++) {
      if (out[j].key === key) {
        view = out[j];
        break;
      }
    }
    if (view === undefined) {
      view = new WorkflowPhaseView();
      view.key = key;
      const phase: string | undefined = member.phase;
      if (phase !== undefined) {
        view.hasPhase = true;
        view.phase = phase;
      }
      out.push(view);
    }
    view.members.push(member);
    addStatusCount(view, member.status);
  }
  for (let i: number = 0; i < out.length; i++) {
    out[i].mode = phaseModeOf(out[i]);
  }
  return out;
}

function buildRunMode(status: string, phases: WorkflowPhaseView[]): string {
  if (abnormalStatus(status)) {
    return 'abnormal';
  }
  for (let i: number = 0; i < phases.length; i++) {
    if (phases[i].mode === 'abnormal') {
      return 'abnormal';
    }
  }
  if (status === 'running') {
    return 'running';
  }
  for (let i: number = 0; i < phases.length; i++) {
    if (phases[i].mode === 'running') {
      return 'running';
    }
  }
  return 'clean';
}

function clonePhase(source: WorkflowPhaseView): WorkflowPhaseView {
  const out: WorkflowPhaseView = new WorkflowPhaseView();
  out.key = source.key;
  out.phase = source.phase;
  out.hasPhase = source.hasPhase;
  out.members = source.members;
  out.running = source.running;
  out.completed = source.completed;
  out.failed = source.failed;
  out.cancelled = source.cancelled;
  out.interrupted = source.interrupted;
  out.mode = source.mode;
  out.open = source.open;
  out.pendingCleanCollapse = source.pendingCleanCollapse;
  out.userOpen = source.userOpen;
  out.version = source.version;
  return out;
}

function initialDisclosure(mode: string, activityCount: number): WorkflowDisclosure {
  const out: WorkflowDisclosure = new WorkflowDisclosure();
  out.mode = mode;
  out.activityCount = activityCount;
  out.open = mode !== 'clean';
  out.pendingCleanCollapse = false;
  out.userOpen = false;
  return out;
}

function advanceDisclosure(current: WorkflowDisclosure, mode: string, activityCount: number,
  focusWithin: boolean): WorkflowDisclosure {
  const keepOpen: boolean = current.userOpen && current.open;
  const sameFacts: boolean = current.mode === mode && current.activityCount === activityCount;
  if (sameFacts) {
    if (keepOpen || !current.pendingCleanCollapse || focusWithin) {
      return current;
    }
    const settled: WorkflowDisclosure = new WorkflowDisclosure();
    settled.mode = current.mode;
    settled.activityCount = current.activityCount;
    settled.open = false;
    settled.pendingCleanCollapse = false;
    settled.userOpen = false;
    return settled;
  }
  if (mode === 'clean') {
    if (keepOpen) {
      const keptOpen: WorkflowDisclosure = new WorkflowDisclosure();
      keptOpen.mode = mode;
      keptOpen.activityCount = activityCount;
      keptOpen.open = true;
      keptOpen.pendingCleanCollapse = false;
      keptOpen.userOpen = true;
      return keptOpen;
    }
    const deferCollapse: boolean = current.open && focusWithin;
    const closed: WorkflowDisclosure = new WorkflowDisclosure();
    closed.mode = mode;
    closed.activityCount = activityCount;
    closed.open = deferCollapse;
    closed.pendingCleanCollapse = deferCollapse;
    closed.userOpen = false;
    return closed;
  }
  if (current.mode === 'clean') {
    const started: WorkflowDisclosure = new WorkflowDisclosure();
    started.mode = mode;
    started.activityCount = activityCount;
    started.open = true;
    started.pendingCleanCollapse = false;
    started.userOpen = false;
    return started;
  }
  if (mode === 'abnormal' && current.mode !== 'abnormal') {
    const opened: WorkflowDisclosure = new WorkflowDisclosure();
    opened.mode = mode;
    opened.activityCount = activityCount;
    opened.open = true;
    opened.pendingCleanCollapse = false;
    opened.userOpen = keepOpen;
    return opened;
  }
  const kept: WorkflowDisclosure = new WorkflowDisclosure();
  kept.mode = mode;
  kept.activityCount = activityCount;
  kept.open = current.open;
  kept.pendingCleanCollapse = false;
  kept.userOpen = keepOpen;
  return kept;
}

function toggleDisclosure(current: WorkflowDisclosure): WorkflowDisclosure {
  const out: WorkflowDisclosure = new WorkflowDisclosure();
  out.mode = current.mode;
  out.activityCount = current.activityCount;
  out.open = !current.open;
  out.pendingCleanCollapse = false;
  out.userOpen = out.open;
  return out;
}

function togglePhaseOpen(view: WorkflowPhaseView): WorkflowPhaseView {
  const out: WorkflowPhaseView = clonePhase(view);
  out.open = !out.open;
  out.pendingCleanCollapse = false;
  out.userOpen = out.open;
  return out;
}

function hasUserOpenPhase(phases: WorkflowPhaseView[]): boolean {
  for (let i: number = 0; i < phases.length; i++) {
    if (phases[i].userOpen && phases[i].open) {
      return true;
    }
  }
  return false;
}

function collapsePendingDisclosure(current: WorkflowDisclosure): WorkflowDisclosure {
  if (!current.pendingCleanCollapse) {
    return current;
  }
  const out: WorkflowDisclosure = new WorkflowDisclosure();
  out.mode = current.mode;
  out.activityCount = current.activityCount;
  out.open = false;
  out.pendingCleanCollapse = false;
  out.userOpen = current.userOpen;
  return out;
}

function phaseDisclosure(view: WorkflowPhaseView): WorkflowDisclosure {
  const out: WorkflowDisclosure = new WorkflowDisclosure();
  out.mode = view.mode;
  out.activityCount = view.members.length;
  out.open = view.open;
  out.pendingCleanCollapse = view.pendingCleanCollapse;
  out.userOpen = view.userOpen;
  return out;
}

function applyPhaseDisclosure(view: WorkflowPhaseView, disclosure: WorkflowDisclosure): void {
  view.mode = disclosure.mode;
  view.open = disclosure.open;
  view.pendingCleanCollapse = disclosure.pendingCleanCollapse;
  view.userOpen = disclosure.userOpen;
}

function advanceWorkflowPanel(currentId: string, currentRun: WorkflowDisclosure,
  currentPhases: WorkflowPhaseView[], info: WorkflowInfo): WorkflowPanelTransition {
  const nextPhases: WorkflowPhaseView[] = buildPhases(info);
  const nextMode: string = buildRunMode(info.status, nextPhases);
  const nextCount: number = info.members.length;
  const out: WorkflowPanelTransition = new WorkflowPanelTransition();
  out.id = info.id;
  if (currentId !== info.id) {
    out.run = initialDisclosure(nextMode, nextCount);
    for (let i: number = 0; i < nextPhases.length; i++) {
      const initial: WorkflowDisclosure = initialDisclosure(nextPhases[i].mode, nextPhases[i].members.length);
      applyPhaseDisclosure(nextPhases[i], initial);
    }
    out.phases = nextPhases;
    return out;
  }

  let phaseStartedCycle: boolean = false;
  let phaseViewer: boolean = false;
  for (let i: number = 0; i < nextPhases.length; i++) {
    const phase: WorkflowPhaseView = nextPhases[i];
    let previous: WorkflowPhaseView | undefined = undefined;
    for (let j: number = 0; j < currentPhases.length; j++) {
      if (currentPhases[j].key === phase.key) {
        previous = currentPhases[j];
        break;
      }
    }
    let disclosure: WorkflowDisclosure = initialDisclosure(phase.mode, phase.members.length);
    if (previous !== undefined) {
      if (previous.userOpen && previous.open) {
        phaseViewer = true;
      }
      disclosure = advanceDisclosure(phaseDisclosure(previous), phase.mode, phase.members.length, false);
      if (previous.mode === 'clean' &&
        (phase.mode !== 'clean' || phase.members.length !== previous.members.length)) {
        phaseStartedCycle = true;
      }
    }
    applyPhaseDisclosure(phase, disclosure);
  }

  let runDisclosure: WorkflowDisclosure = advanceDisclosure(currentRun, nextMode, nextCount, phaseViewer);
  if (phaseStartedCycle && nextMode !== 'clean' && !runDisclosure.open) {
    const reopened: WorkflowDisclosure = new WorkflowDisclosure();
    reopened.mode = runDisclosure.mode;
    reopened.activityCount = runDisclosure.activityCount;
    reopened.open = true;
    reopened.pendingCleanCollapse = false;
    reopened.userOpen = false;
    runDisclosure = reopened;
  }
  out.run = runDisclosure;
  out.phases = nextPhases;
  return out;
}

@Component
export struct MobileWorkflowPanel {
  @Prop @Watch('onInfoChanged') info: WorkflowInfo;
  @Prop childIds: string[] = [];
  previous: () => WorkflowPanelTransition | undefined = (): WorkflowPanelTransition | undefined => undefined;
  remember: (view: WorkflowPanelTransition) => void = (_view: WorkflowPanelTransition): void => {};
  onOpen: (id: string) => void = (_id: string): void => {};
  @State private runOpen: boolean = false;
  @State private phases: WorkflowPhaseView[] = [];
  private currentId: string = '';
  private runMode: string = 'clean';
  private runCount: number = 0;
  private runUserOpen: boolean = false;
  private runPendingCleanCollapse: boolean = false;
  private revision: number = 0;
  private active: boolean = false;

  aboutToAppear(): void {
    this.active = true;
    this.sync(this.previous());
  }

  aboutToDisappear(): void {
    this.active = false;
  }

  private onInfoChanged(): void {
    if (this.active) {
      this.sync();
    }
  }

  private currentRunDisclosure(): WorkflowDisclosure {
    const current: WorkflowDisclosure = new WorkflowDisclosure();
    current.mode = this.runMode;
    current.activityCount = this.runCount;
    current.open = this.runOpen;
    current.pendingCleanCollapse = this.runPendingCleanCollapse;
    current.userOpen = this.runUserOpen;
    return current;
  }

  private saveView(): void {
    if (!this.active) { return; }
    const state = new WorkflowPanelTransition();
    state.id = this.currentId;
    state.run = this.currentRunDisclosure();
    state.phases = this.phases;
    this.remember(state);
  }

  private sync(previous?: WorkflowPanelTransition): void {
    const next: WorkflowPanelTransition = advanceWorkflowPanel(previous?.id ?? this.currentId,
      previous?.run ?? this.currentRunDisclosure(), previous?.phases ?? this.phases, this.info);
    for (let i: number = 0; i < next.phases.length; i++) {
      next.phases[i].version = ++this.revision;
    }
    this.currentId = next.id;
    this.runMode = next.run.mode;
    this.runCount = next.run.activityCount;
    this.runOpen = next.run.open;
    this.runPendingCleanCollapse = next.run.pendingCleanCollapse;
    this.runUserOpen = next.run.userOpen;
    this.phases = next.phases;
    this.saveView();
  }

  private toggleRun(): void {
    const next: WorkflowDisclosure = toggleDisclosure(this.currentRunDisclosure());
    this.runOpen = next.open;
    this.runPendingCleanCollapse = next.pendingCleanCollapse;
    this.runUserOpen = next.userOpen;
    this.saveView();
  }

  private togglePhase(key: string): void {
    const next: WorkflowPhaseView[] = [];
    for (let i: number = 0; i < this.phases.length; i++) {
      let copy: WorkflowPhaseView = clonePhase(this.phases[i]);
      if (copy.key === key) {
        copy = togglePhaseOpen(copy);
        copy.version = ++this.revision;
      }
      next.push(copy);
    }
    if (!hasUserOpenPhase(next)) {
      const settled: WorkflowDisclosure = collapsePendingDisclosure(this.currentRunDisclosure());
      this.runOpen = settled.open;
      this.runPendingCleanCollapse = settled.pendingCleanCollapse;
      this.runUserOpen = settled.userOpen;
    }
    this.phases = next;
    this.saveView();
  }

  private fallback(id: Resource, value: string): string {
    return localizedOr(getContext(this), id, value);
  }

  private runTitle(): string {
    const name: string = this.info.name;
    return name.length > 0 ? name : this.fallback($r('app.string.mobile_workflow_title'), '工作流');
  }

  private phaseTitle(phase: WorkflowPhaseView): string {
    if (!phase.hasPhase) {
      return this.fallback($r('app.string.mobile_workflow_phase_unassigned'), '未分阶段');
    }
    if (phase.phase.length === 0) {
      return this.fallback($r('app.string.mobile_workflow_phase_empty'), '空阶段名');
    }
    return phase.phase;
  }

  private memberLabel(member: WorkflowMember): string {
    return member.label.length > 0
      ? member.label
      : this.fallback($r('app.string.mobile_workflow_member_empty'), '空成员名');
  }

  private statusText(status: string): string {
    if (status === 'running') {
      return this.fallback($r('app.string.mobile_workflow_status_running'), '运行中');
    }
    if (status === 'completed') {
      return this.fallback($r('app.string.mobile_workflow_status_completed'), '已完成');
    }
    if (status === 'failed') {
      return this.fallback($r('app.string.mobile_workflow_status_failed'), '失败');
    }
    if (status === 'cancelled') {
      return this.fallback($r('app.string.mobile_workflow_status_cancelled'), '已取消');
    }
    if (status === 'interrupted') {
      return this.fallback($r('app.string.mobile_workflow_status_interrupted'), '已中断');
    }
    return this.fallback($r('app.string.mobile_workflow_status_unknown'), '未知状态');
  }

  private statusColor(status: string): string {
    if (status === 'running') {
      return Light.ACCENT;
    }
    if (status === 'completed') {
      return Light.SUCCESS;
    }
    if (status === 'failed') {
      return Light.DANGER;
    }
    if (status === 'cancelled' || status === 'interrupted') {
      return Light.WARNING;
    }
    return Light.TEXT_TERTIARY;
  }

  private countOf(phase: WorkflowPhaseView, status: string): number {
    if (status === 'running') {
      return phase.running;
    }
    if (status === 'completed') {
      return phase.completed;
    }
    if (status === 'failed') {
      return phase.failed;
    }
    if (status === 'cancelled') {
      return phase.cancelled;
    }
    if (status === 'interrupted') {
      return phase.interrupted;
    }
    return 0;
  }

  private countText(status: string, count: number): string {
    return this.statusText(status) + ' ' + count;
  }

  private phaseSummary(phase: WorkflowPhaseView): string {
    const activeStatuses: string[] = [];
    if (phase.running > 0) {
      activeStatuses.push('running');
    }
    if (phase.failed > 0) {
      activeStatuses.push('failed');
    }
    if (phase.cancelled > 0) {
      activeStatuses.push('cancelled');
    }
    if (phase.interrupted > 0) {
      activeStatuses.push('interrupted');
    }
    if (activeStatuses.length === 0) {
      return this.countText('completed', phase.completed);
    }
    const parts: string[] = [];
    if (phase.interrupted > 0 && phase.completed > 0) {
      parts.push(this.countText('completed', phase.completed));
    }
    for (let i: number = 0; i < activeStatuses.length; i++) {
      parts.push(this.countText(activeStatuses[i], this.countOf(phase, activeStatuses[i])));
    }
    return parts.join(' · ');
  }

  private canOpenMember(childId: string): boolean {
    return childId.length > 0 && this.childIds.indexOf(childId) >= 0;
  }

  @Builder
  StatusDot(status: string, size: number) {
    if (status === 'running') {
      Circle()
        .width(size)
        .height(size)
        .fillOpacity(0)
        .stroke(Light.ACCENT)
        .strokeWidth(1.6)
    } else {
      Circle()
        .width(size)
        .height(size)
        .fill(this.statusColor(status))
    }
  }

  @Builder
  RunHeader() {
    Row({ space: 8 }) {
      Stack({ alignContent: Alignment.Center }) {
        WebUiIcon({ glyph: WebUiGlyph.LAYERS, iconSize: 17, color: Light.ACCENT, strokeWidth: 1.25 })
      }
      .width(32)
      .height(32)
      .borderRadius(10)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })

      Column({ space: 2 }) {
        Text(this.runTitle())
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
        Row({ space: 8 }) {
          Text($r('app.string.mobile_workflow_members', this.info.members.length))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
          Row({ space: 4 }) {
            this.StatusDot(this.info.status, 9)
            Text(this.statusText(this.info.status))
              .fontSize(12)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
          }
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      SymbolGlyph(this.runOpen ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
        .fontSize(12)
        .fontColor([Light.TEXT_TERTIARY])
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: 8, right: 10, top: 8, bottom: 8 })
    .borderRadius(16)
    .alignItems(VerticalAlign.Center)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .accessibilityGroup(true)
    .accessibilityText(this.runOpen
      ? $r('app.string.mobile_workflow_run_collapse_aria', this.runTitle())
      : $r('app.string.mobile_workflow_run_expand_aria', this.runTitle()))
    .onClick((): void => {
      this.toggleRun();
    })
  }

  @Builder
  MemberContent(member: WorkflowMember) {
    Row({ space: 8 }) {
      Stack({ alignContent: Alignment.Center }) {
        this.StatusDot(member.status, 9)
      }
      .width(16)
      .height(24)

      Text(this.memberLabel(member))
        .fontSize(14)
        .fontColor(this.canOpenMember(member.childId) ? Light.ACCENT : Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      Text(this.statusText(member.status))
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
        .maxLines(1)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  MemberRow(member: WorkflowMember) {
    if (this.canOpenMember(member.childId)) {
      Row() {
        this.MemberContent(member)
      }
      .width('100%')
      .constraintSize({ minHeight: 40 })
      .padding({ left: 2, right: 4 })
      .borderRadius(9)
      .alignItems(VerticalAlign.Center)
      .backgroundColor(Color.Transparent)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .clickEffect(null)
      .accessibilityGroup(true)
      .accessibilityText($r('app.string.mobile_workflow_member_open_aria',
        this.memberLabel(member), this.statusText(member.status)))
      .onClick((): void => {
        this.onOpen(member.childId);
      })
    } else {
      Row() {
        this.MemberContent(member)
      }
      .width('100%')
      .constraintSize({ minHeight: 40 })
      .padding({ left: 2, right: 4 })
      .alignItems(VerticalAlign.Center)
      .accessibilityGroup(true)
      .accessibilityText($r('app.string.mobile_workflow_member_aria',
        this.memberLabel(member), this.statusText(member.status)))
    }
  }

  @Builder
  PhaseSection(phase: WorkflowPhaseView) {
    Column() {
      Row({ space: 6 }) {
        SymbolGlyph(phase.open ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
          .fontSize(10)
          .fontColor([Light.TEXT_TERTIARY])
        Text(this.phaseTitle(phase))
          .fontSize(13)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        Text($r('app.string.mobile_workflow_members', phase.members.length))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
        Text(this.phaseSummary(phase))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .textAlign(TextAlign.End)
          .constraintSize({ maxWidth: 132 })
      }
      .width('100%')
      .constraintSize({ minHeight: 38 })
      .padding({ left: 4, right: 4, top: 4, bottom: 4 })
      .borderRadius(10)
      .alignItems(VerticalAlign.Center)
      .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
      .clickEffect(null)
      .accessibilityGroup(true)
      .accessibilityText(phase.open
        ? $r('app.string.mobile_workflow_phase_collapse_aria', this.phaseTitle(phase))
        : $r('app.string.mobile_workflow_phase_expand_aria', this.phaseTitle(phase)))
      .onClick((): void => {
        this.togglePhase(phase.key);
      })

      if (phase.open) {
        Column() {
          ForEach(phase.members, (member: WorkflowMember) => {
            this.MemberRow(member)
          }, (member: WorkflowMember): string => member.seq.toString() + '|' + member.childId + '|' +
            member.label + '|' + member.status + '|' + (member.phase === undefined ? 'm' : 'v:' + member.phase))
        }
        .width('100%')
        .padding({ left: 18, right: 0, bottom: 4 })
      }
    }
    .width('100%')
  }

  build() {
    Column() {
      this.RunHeader()
      if (this.runOpen) {
        Divider()
          .strokeWidth(0.5)
          .color(Light.DIVIDER)
          .margin({ left: 12, right: 12 })
        Column({ space: 2 }) {
          if (this.phases.length === 0) {
            Text($r('app.string.mobile_workflow_empty'))
              .fontSize(13)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')
              .padding({ left: 12, right: 8, top: 2, bottom: 6 })
          } else {
            ForEach(this.phases, (phase: WorkflowPhaseView) => {
              this.PhaseSection(phase)
            }, (phase: WorkflowPhaseView): string => phase.key + '|' + phase.version.toString())
          }
        }
        .width('100%')
        .padding({ left: 8, right: 6, top: 4, bottom: 8 })
      }
    }
    .width('100%')
    .borderRadius(16)
    .backgroundColor(Light.SURFACE)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .clip(true)
  }
}