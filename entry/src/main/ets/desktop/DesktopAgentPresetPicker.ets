import { uiMaterial } from '@kit.ArkUI';
import { deviceInfo } from '@kit.BasicServicesKit';
import { immersiveMaterialOf } from 'platform';
import { getArray, getBoolean, getString } from 'connection';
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

/**
 * 预设面板材质：API≥26 用沉浸光感 THICK 且 interactive=true——交互光感会随悬停/按压变化，
 * 同时兼顾鼠标悬停与触控点按的手感；不支持时返回 undefined，由面板 backgroundColor 兜底。
 */
function presetPanelMaterial(): uiMaterial.ImmersiveMaterial | undefined {
  if (deviceInfo.sdkApiVersion < 26) { return undefined; }
  try {
    if (uiMaterial.isImmersiveMaterialSupported()) {
      return immersiveMaterialOf(uiMaterial.ImmersiveStyle.THICK, false);
    }
  } catch (_) { }
  return undefined;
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
  /** 按下项：鼠标/触摸按下时给更深底色反馈（与工作区下拉一致的按压手感）。 */
  @State private presetPressedId: string = '';
  /** 沉浸光感材质（API≥26），不支持时为 undefined，面板 backgroundColor 兜底。 */
  private readonly panelMaterial: uiMaterial.ImmersiveMaterial | undefined = presetPanelMaterial();
  private active: boolean = false;
  private version: number = 0;

  aboutToAppear(): void {
    this.active = true;
    this.load();
    // host 可能晚于首帧注入：短暂重试一次，避免首帧 host 为空导致 roster 永不加载。
    if (this.host === undefined) {
      setTimeout((): void => { this.load(); }, 1200);
    }
  }

  private hostChanged(): void { this.load(); }

  aboutToDisappear(): void {
    this.active = false;
    this.version++;
  }

  private sessionChanged(): void {
    this.version++;
    this.accepted = '';
    this.busy = false;
    this.closeMenu();
  }

  private projectionChanged(): void { this.accepted = ''; }

  private closeMenu(): void { this.open = false; }

  private async load(): Promise<void> {
    const host = this.host;
    if (host === undefined) { return; }
    const choices = await readPresetRoster(host);
    if (this.active && this.host === host && choices !== undefined) { this.choices = choices; }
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
    // 只读投影（非 editable）不会加载候选表，choices 为空时这里曾直接回 id，
    // 于是内置预设显示成裸 "standard"；内置 id 应当同样走本地化表。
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
        if (!event.isVisible) { this.closeMenu(); }
      }
    };
    return options;
  }

  private async select(choice: DesktopAgentPresetChoice): Promise<void> {
    this.closeMenu();
    const host = this.host;
    const owner = this.sessionId;
    if (!owner || !this.active || !this.editable || this.busy || host === undefined || this.currentId() === choice.id ||
        !desktopPresetVisible(choice.id, choice.name, this.developerTools)) { return; }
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


  // 参考 Windows 版 DSH 预设菜单：两行（标题白 / 描述灰）+ 行尾勾，每项是独立圆角卡片，
  // 悬停/选中时浅灰圆角底（`desktop_surface_hover`），内边距 16/12、项间 4、面板 padding 8 圆角 16。
  // Menu / MenuItem 无法做「每项圆角卡片」，故用 bindPopup 自绘浮层。
  @Builder
  private PresetPanel() {
    Column({ space: 4 }) {
      ForEach(this.available(), (choice: DesktopAgentPresetChoice): void => {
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
        }
        .width('100%').alignItems(VerticalAlign.Center)
        .constraintSize({ minHeight: 48 })
        .padding({ left: 16, right: 16, top: 12, bottom: 12 })
        .borderRadius(Radius.M)
        .hoverEffect(HoverEffect.None)
        .backgroundColor(this.presetPressedId === choice.id ? $r('app.color.desktop_surface_hover_solid') :
          (this.presetHoverId === choice.id ? $r('app.color.desktop_surface_hover') : Color.Transparent))
        .onHover((hovering: boolean): void => { this.presetHoverId = hovering ? choice.id : ''; })
        .onTouch((event: TouchEvent): void => {
          if (event.type === TouchType.Down) { this.presetPressedId = choice.id; }
          else if (event.type === TouchType.Up || event.type === TouchType.Cancel) { this.presetPressedId = ''; }
        })
        .onClick((): void => { this.select(choice); })
        .focusable(true).focusBox(desktopFocusBox()).focusOnTouch(false)
        .key('desktopAgentPreset-' + choice.id)
      }, (choice: DesktopAgentPresetChoice): string => choice.id)
    }
    .width(360).padding(8)
    // 材质 / 圆角 / 阴影由 popup 容器的 systemMaterial 提供（与左侧工作区下拉一致），内容自身透明。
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
          .enabled(!this.pickerDisabled()).onClick((): void => {
            this.open = !this.open;
            if (this.open) { this.load(); }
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
