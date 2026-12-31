import { KeyCode } from '@kit.InputKit';
import { getArray, getBoolean, getString } from 'connection';
import { desktopMenuOptions } from './DesktopMenuOptions';
import type { RpcResult } from 'connection';
import { desktopHostProblem } from './DesktopHostActions';
import type { DesktopHostActions } from './DesktopHostActions';
import { desktopPresetVisible } from './DesktopCodingTools';
import { DESKTOP_TYPE_BADGE_LINE, DESKTOP_TYPE_SMALL_LINE } from './DesktopSurfaceTokens';
import { Fs, Radius } from 'appstate';
import { desktopFocusBox } from './DesktopFocus';

interface DesktopAgentPresetChoice {
  id: string;
  name?: string;
  description?: string;
  broken?: string;
  isDefault?: boolean;
}

interface DesktopPresetCaptionArgs {
  disabled: boolean;
}

class DesktopAgentPresetRosterRead {
  expires: number = Number.POSITIVE_INFINITY;
  readonly result: Promise<DesktopAgentPresetChoice[] | undefined>;

  constructor(host: DesktopHostActions) {
    this.result = host.call('agentPresets/list').then((reply: RpcResult): DesktopAgentPresetChoice[] | undefined => {
      this.expires = Date.now() + (reply.ok ? 15000 : 2000);
      if (!reply.ok) { return undefined; }
      const rows: DesktopAgentPresetChoice[] = [];
      for (const item of getArray(reply.value, 'presets') ?? []) {
        const id = getString(item, 'id');
        if (id) {
          rows.push({ id: id, name: getString(item, 'name'), description: getString(item, 'description'),
            broken: getString(item, 'broken'), isDefault: getBoolean(item, 'isDefault') });
        }
      }
      return rows;
    }, (): undefined => {
      this.expires = Date.now() + 2000;
      return undefined;
    });
  }
}

const presetRosters = new WeakMap<DesktopHostActions, DesktopAgentPresetRosterRead>();

function readPresetRoster(host: DesktopHostActions): Promise<DesktopAgentPresetChoice[] | undefined> {
  const cached = presetRosters.get(host);
  if (cached !== undefined && cached.expires > Date.now()) { return cached.result; }
  const read = new DesktopAgentPresetRosterRead(host);
  presetRosters.set(host, read);
  return read.result;
}


export async function desktopCreatorAvailability(host: DesktopHostActions): Promise<boolean | undefined> {
  const roster = await readPresetRoster(host);
  return roster?.some((preset: DesktopAgentPresetChoice): boolean =>
    preset.id === 'cordis' && preset.broken === undefined);
}

// rc.4 display.ts 按发布名称区分内置与自定义。名称、描述和分组共用同一份表。
interface DesktopPresetCopy { id: string; name: Resource; description: Resource; }
const PRESET_COPY: DesktopPresetCopy[] = [
  { id: 'standard', name: $r('app.string.desktop_agent_preset_standard'), description: $r('app.string.desktop_agent_preset_standard_description') },
  { id: 'chat', name: $r('app.string.desktop_agent_preset_chat'), description: $r('app.string.desktop_agent_preset_chat_description') },
  { id: 'ptc', name: $r('app.string.desktop_agent_preset_ptc'), description: $r('app.string.desktop_agent_preset_ptc_description') },
  { id: 'minimal', name: $r('app.string.desktop_agent_preset_minimal'), description: $r('app.string.desktop_agent_preset_minimal_description') },
  { id: 'cordis', name: $r('app.string.desktop_agent_preset_cordis'), description: $r('app.string.desktop_agent_preset_cordis_description') }
];

export function desktopAgentPresetBuiltIn(id: string): boolean {
  return PRESET_COPY.some((row: DesktopPresetCopy): boolean => row.id === id);
}

export function desktopAgentPresetName(id: string, name?: string): ResourceStr {
  return name ?? PRESET_COPY.find((row: DesktopPresetCopy): boolean => row.id === id)?.name ?? id;
}

export function desktopAgentPresetDescription(id: string, name?: string, description?: string): ResourceStr {
  const copy = name === undefined ? PRESET_COPY.find((row: DesktopPresetCopy): boolean => row.id === id) : undefined;
  return copy?.description ?? (description || $r('app.string.desktop_agent_preset_no_description'));
}

function displayDescription(choice: DesktopAgentPresetChoice): ResourceStr {
  return desktopAgentPresetDescription(choice.id, choice.name, choice.description);
}

@Component
export struct DesktopAgentPresetPicker {
  @Prop @Watch('hostChanged') host: DesktopHostActions | undefined = undefined;
  @Prop @Watch('sessionChanged') sessionId: string = '';
  @Prop @Watch('projectionChanged') presetId: string = '';
  @Prop @Watch('closeMenu') editable: boolean = false;
  @Prop @Watch('closeMenu') developerTools: boolean = true;
  @State private choices: DesktopAgentPresetChoice[] = [];
  @State private accepted: string = '';
  @State private open: boolean = false;
  @State private busy: boolean = false;
  @State private hovered: boolean = false;
  @State private presetHoverId: string = '';


  /** 复用工作区下拉的 popup 材质（desktopMenuOptions().systemMaterial），确保观感与其完全一致。 */
  private readonly panelMaterial = desktopMenuOptions(Placement.BottomLeft).systemMaterial;
  private active: boolean = false;
  private version: number = 0;
  private readonly menuScroller: Scroller = new Scroller();
  private menuSerial: number = 0;
  private restoreAnchor: boolean = false;
  private rosterVersion: number = 0;

  aboutToAppear(): void {
    this.active = true;
    this.load();
  }

  // host 晚于首帧时由 @Watch 加载，不重复安排延迟读取。
  private hostChanged(): void {
    this.sessionChanged();
    this.choices = [];
    this.load();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.rosterVersion++;
    this.sessionChanged();
  }

  private sessionChanged(): void {
    this.version++;
    this.accepted = '';
    this.busy = false;
    this.closeMenu();
  }

  private projectionChanged(): void { this.accepted = ''; }

  private closeMenu(): void {
    this.restoreAnchor = false;
    this.open = false;
    this.presetHoverId = '';
  }

  private dismissToAnchor(): void {
    this.closeMenu();
    this.restoreAnchor = true;
  }

  // Hero, header and dock can all mount a picker, even for the same session.
  private presetFocusId(rowId: string = ''): string {
    const owner = 'desktopAgentPresetPicker-' + this.getUniqueId().toString();
    return rowId === '' ? owner : owner + '-row-' + rowId;
  }

  private focusPreset(id: string): void {
    try {
      this.getUIContext().getFocusController().requestFocus(id);
    } catch (_) {
      // The target may have detached. Never retry over a newer focus owner.
    }
  }

  private menuKey(event: KeyEvent, rowId: string = ''): boolean {
    if (!this.open || !this.active || !this.editable || event.type !== KeyType.Down ||
      event.metaKey === 1 || event.getModifierKeyState?.(['Ctrl']) === true ||
      event.getModifierKeyState?.(['Alt']) === true) { return false; }
    const key = event.keyCode;
    const tab = key === KeyCode.KEYCODE_TAB;
    const shift = event.getModifierKeyState?.(['Shift']) === true;
    if ((tab && shift) || (key === KeyCode.KEYCODE_ESCAPE && !shift)) {
      event.stopPropagation();
      this.dismissToAnchor();
      return true;
    }
    const rows = this.available();
    if (rows.length === 0) { return false; }
    const index = rows.findIndex((row: DesktopAgentPresetChoice): boolean => row.id === rowId);
    if (rowId && index < 0) { return false; }
    if (tab && index >= 0) {
      event.stopPropagation();
      this.select(rows[index]);
      return true;
    }
    // Enter and Space use the native Button click. Tab enters the list at its first row.
    let next = 0;
    if (key === KeyCode.KEYCODE_MOVE_END) { next = rows.length - 1; }
    else if (key === KeyCode.KEYCODE_DPAD_UP) { next = index <= 0 ? rows.length - 1 : index - 1; }
    else if (key === KeyCode.KEYCODE_DPAD_DOWN) { next = (index + 1) % rows.length; }
    else if (!tab && key !== KeyCode.KEYCODE_MOVE_HOME) { return false; }
    event.stopPropagation();
    this.presetHoverId = '';
    // 系统未显示键盘焦点环时，聚焦屏外按钮不会自动滚动。显式带入首尾行。
    if (next === 0 || next === rows.length - 1) {
      this.menuScroller.scrollEdge(next === 0 ? Edge.Top : Edge.Bottom);
    }
    this.focusPreset(this.presetFocusId(rows[next].id));
    return true;
  }

  private async load(): Promise<void> {
    const host = this.host;
    const request = ++this.rosterVersion;
    if (!this.active || host === undefined) { return; }
    const choices = await readPresetRoster(host);
    if (!this.active || request !== this.rosterVersion || this.host !== host ||
      choices === undefined || choices === this.choices) { return; }
    const count = this.open ? this.available().length : 0;
    this.choices = choices;
    if (this.open && this.available().length !== count) { this.closeMenu(); }
  }

  private currentId(): string { return this.accepted || this.presetId || this.fallbackId(); }

  /**
   * 当前值缺失时的显示兜底：部署默认预设（isDefault），其次 roster 首项。
   * 与 WebUI seat-store 的 fallback 一致——新会话 header 还没有 agentPreset（投影为 null）时，
   * chip 仍显示部署默认预设名，而不是隐藏或显示空串。
   */
  private fallbackId(): string {
    const preferred = this.choices.find((row: DesktopAgentPresetChoice): boolean => row.isDefault === true);
    if (preferred !== undefined) { return preferred.id; }
    return this.choices.length > 0 ? this.choices[0].id : '';
  }

  private currentName(): ResourceStr {
    const id = this.currentId();
    const choice = this.choices.find((row: DesktopAgentPresetChoice): boolean => row.id === id);
    return desktopAgentPresetName(id, choice?.name);
  }

  private available(): DesktopAgentPresetChoice[] {
    return this.choices.filter((choice: DesktopAgentPresetChoice): boolean =>
      desktopPresetVisible(choice.id, choice.name, this.developerTools));
  }

  private pickerDisabled(): boolean {
    return this.busy || this.available().length === 0;
  }

  // WebUI AgentPresetSeat.module.css:18-50：`.seat` 文字 label-primary，`:disabled` 取
  // label-quaternary；随包主题 CSS 未定义 quaternary 变量（var 落回继承），原生取既有弱化档
  // desktop_surface_label_tertiary。
  private captionColor(disabled: boolean): ResourceColor {
    return disabled ? $r('app.color.desktop_surface_label_tertiary') : $r('app.color.desktop_surface_label_primary');
  }

  private menuOptions(): CustomPopupOptions {
    // 与左侧「选工作区」下拉一致：材质 / 圆角 / 阴影一律由 popup 容器的 systemMaterial 承担
    //（子窗内才生效），面板内容自身不叠背景——否则会叠加灰色、与工作区菜单不一致。
    const serial = this.menuSerial;
    const options: CustomPopupOptions = {
      builder: (): void => { this.PresetPanel(); },
      placement: Placement.BottomLeft,
      targetSpace: 4,
      enableArrow: false,
      mask: false,
      autoCancel: true,
      focusable: true,
      offset: { x: 0, y: 0 },
      radius: Radius.L,
      systemMaterial: this.panelMaterial,
      popupColor: this.panelMaterial === undefined ? $r('app.color.desktop_surface_menu_fill') : Color.Transparent,
      onStateChange: (event: PopupStateChangeParam): void => {
        if (event.isVisible || serial !== this.menuSerial) { return; }
        const restore = this.restoreAnchor;
        this.closeMenu();
        if (restore && this.active && this.editable && !this.pickerDisabled()) {
          this.focusPreset(this.presetFocusId());
        }
      }
    };
    return options;
  }

  private async select(choice: DesktopAgentPresetChoice): Promise<void> {
    if (!this.open) { return; }
    this.dismissToAnchor();
    const host = this.host;
    const owner = this.sessionId;
    if (!owner || !this.active || !this.editable || this.busy || host === undefined || this.currentId() === choice.id ||
        !this.available().some((item: DesktopAgentPresetChoice): boolean => item.id === choice.id)) { return; }
    this.busy = true;
    this.hovered = false;
    const version = ++this.version;
    const reply = await host.call('agentPresets/select', { 'agentId': owner, 'agentPreset': choice.id });
    if (version !== this.version || !this.active || host !== this.host || this.sessionId !== owner) { return; }
    this.busy = false;
    if (reply.ok && typeof reply.value === 'string' && reply.value) {
      this.accepted = reply.value;
    } else {
      const problem = desktopHostProblem(reply);
      this.getUIContext().getPromptAction().showToast({ message: problem ||
        $r('app.string.desktop_agent_preset_selection_failed') });
    }
  }


  // Windows 版 DSH 预设菜单：两行（标题白 / 描述灰）+ 行尾勾，每项是独立圆角卡片。
  // 每项用 Button(type Normal, TEXTUAL) 包裹——与左侧「选工作区」下拉的 WorkspaceRow 同款，
  // 「按下色」直接复用 Button 的系统按压效果，从而与其完全一致；悬停仍用 desktop_surface_hover。
  @Builder
  private PresetPanel() {
    Scroll(this.menuScroller) {
      Column({ space: 4 }) {
        ForEach(this.available(), (choice: DesktopAgentPresetChoice): void => {
          Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
            Row({ space: 8 }) {
              Column({ space: 2 }) {
                Text(desktopAgentPresetName(choice.id, choice.name))
                  .fontSize(Fs.SECONDARY).lineHeight(DESKTOP_TYPE_SMALL_LINE).fontWeight(FontWeight.Regular)
                  .fontColor($r('app.color.desktop_surface_label_primary'))
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                Text(displayDescription(choice))
                  .fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_BADGE_LINE)
                  .fontColor($r('app.color.desktop_surface_label_caption'))
                  .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
              if (this.currentId() === choice.id) {
                Image($r('app.media.dsh_dock_check')).width(14).height(14).supportSvg2(true)
                  .colorFilter($r('app.color.desktop_surface_label_primary')).draggable(false).flexShrink(0)
              }
            }.width('100%').alignItems(VerticalAlign.Center)
          }
          .width('100%').constraintSize({ minHeight: 48 })
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .borderRadius(Radius.M)
          .hoverEffect(HoverEffect.None)
          .backgroundColor(this.presetHoverId === choice.id ? $r('app.color.desktop_surface_hover') : Color.Transparent)
          .onHover((hovering: boolean): void => {
            if (hovering && this.open) { this.presetHoverId = choice.id; }
            else if (this.presetHoverId === choice.id) { this.presetHoverId = ''; }
          })
          .onClick((): void => { this.select(choice); })
          .focusable(true).focusBox(desktopFocusBox()).focusOnTouch(false)
          .key('desktopAgentPreset-' + choice.id).id(this.presetFocusId(choice.id))
          .accessibilityGroup(true).accessibilitySelected(this.currentId() === choice.id)
          .onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event, choice.id))
        }, (choice: DesktopAgentPresetChoice): string => JSON.stringify([choice.id, choice.name, choice.description]))
      }.width('100%')
    }.width(360).padding(8).scrollBar(BarState.Auto)
    .focusable(true).defaultFocus(true)
    .onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event))
    // 材质 / 圆角 / 阴影由 popup 容器的 systemMaterial 提供（与左侧工作区下拉一致）。
  }


  @Builder
  private Caption($$: DesktopPresetCaptionArgs) {
    Image($r('app.media.dsh_agent_preset_outline')).width(16).height(16).supportSvg2(true)
      .draggable(false).accessibilityLevel('no')
    Text(this.currentName()).fontSize(Fs.COMPACT).lineHeight(DESKTOP_TYPE_SMALL_LINE).fontWeight(FontWeight.Medium)
      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      .fontColor(this.captionColor($$.disabled)).flexShrink(1)
  }

  build() {
    Row() {
      if (this.editable) {
        if (this.choices.length > 0 && this.currentId()) {
          Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
            // WebUI AgentPresetSeat + PresetPicker.tsx:139-141（图标 agent-preset-outline 16、chevron-down-outline 14）：
            // WebUI 的 AgentPresetSeat（AgentPresetSeat.module.css:13-50,119-122）：
            // 锚点 min-width 54；seat 13/20、500、label-primary、gap 4、min-height 28、
            // padding 0 8、radius-sm 8、max-width min(100%,240px)；展开/悬停底 interactive-bg-hover；
            // 禁用色 label-quaternary；chevron label-caption。
            Row({ space: 4 }) {
              this.Caption({ disabled: this.pickerDisabled() })
              Image($r('app.media.dsh_queue_chevron_down_outline')).width(14).height(14).supportSvg2(true)
                .colorFilter($r('app.color.desktop_surface_label_caption'))
                .draggable(false).accessibilityLevel('no')
            }.constraintSize({ minWidth: 0 })
          }.key('desktopAgentPresetPicker').height(28).constraintSize({ minWidth: 54, maxWidth: 240 })
          .padding({ left: 8, right: 8 }).borderRadius(Radius.S).focusOnTouch(false).focusBox(desktopFocusBox())
          .backgroundColor(this.open || (this.hovered && !this.pickerDisabled()) ?
            $r('app.color.desktop_surface_hover') : Color.Transparent)
          .hoverEffect(HoverEffect.None)
          .onHover((hovered: boolean): void => { this.hovered = hovered && !this.pickerDisabled(); })
          .accessibilityGroup(true).accessibilitySelected(this.open)
          .accessibilityText($r('app.string.desktop_a11y_agent_preset_picker'))
          .id(this.presetFocusId())
          .onKeyPreIme((event: KeyEvent): boolean => this.menuKey(event))
          .enabled(!this.pickerDisabled()).onClick((): void => {
            this.menuSerial++;
            this.restoreAnchor = false;
            this.open = !this.open;
            if (this.open) { this.load(); } else { this.closeMenu(); }
          })
          .bindPopup(this.open, this.menuOptions())
        }
      } else {
        Row({ space: 6 }) { this.Caption({ disabled: false }) }
          .key('desktopAgentPresetLabel').accessibilityGroup(true)
      }
    }
  }
}
