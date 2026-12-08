import { getArray, getString } from 'connection';
import type { RpcResult } from 'connection';
import { desktopHostProblem } from './DesktopHostActions';
import type { DesktopHostActions } from './DesktopHostActions';
import { desktopPresetVisible } from './DesktopCodingTools';
import { controlMaterial, dialogMaterial } from 'platform';

interface DesktopAgentPresetChoice {
  id: string;
  name?: string;
  description?: string;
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
        if (id) { rows.push({ id: id, name: getString(item, 'name'), description: getString(item, 'description') }); }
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
  return roster?.some((preset: DesktopAgentPresetChoice): boolean => preset.id === 'cordis');
}

export function desktopAgentPresetName(id: string, name?: string): ResourceStr {
  // 宿主会把这些内置预设的 name 原样回成 id（如 "standard"），屏上就成了未本地化的裸 id；
  // 随包 WebUI 对内置预设一律走自己的文案表（display.ts 的 presetStandardName 等），
  // 所以 name 与 id 相同时也按内置表取名，只有真正的自定义名字才直接显示。
  if (name !== undefined && name !== id) { return name; }
  switch (id) {
    case 'standard': return $r('app.string.desktop_agent_preset_standard');
    case 'ptc': return $r('app.string.desktop_agent_preset_ptc');
    case 'minimal': return $r('app.string.desktop_agent_preset_minimal');
    case 'cordis': return $r('app.string.desktop_agent_preset_cordis');
    default: return id;
  }
}

function displayDescription(choice: DesktopAgentPresetChoice): ResourceStr {
  if (choice.name === undefined || choice.name === choice.id) {
    switch (choice.id) {
      case 'standard': return $r('app.string.desktop_agent_preset_standard_description');
      case 'ptc': return $r('app.string.desktop_agent_preset_ptc_description');
      case 'minimal': return $r('app.string.desktop_agent_preset_minimal_description');
      case 'cordis': return $r('app.string.desktop_agent_preset_cordis_description');
      default: break;
    }
  }
  return choice.description ?? $r('app.string.desktop_agent_preset_no_description');
}

@Component
export struct DesktopAgentPresetPicker {
  host?: DesktopHostActions;
  @Prop @Watch('sessionChanged') sessionId: string = '';
  @Prop @Watch('projectionChanged') presetId: string = '';
  @Prop @Watch('closeMenu') editable: boolean = false;
  @Prop @Watch('closeMenu') developerTools: boolean = true;
  @State private choices: DesktopAgentPresetChoice[] = [];
  @State private accepted: string = '';
  @State private busy: boolean = false;
  private active: boolean = false;
  private version: number = 0;

  aboutToAppear(): void {
    this.active = true;
    this.load();
  }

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

  /** Select 自己管菜单开合；这里只负责让候选表跟上会话 / 可编辑 / 开发者工具开关的变化。 */
  private closeMenu(): void { this.load(); }

  private async load(): Promise<void> {
    const host = this.host;
    if (host === undefined) { return; }
    const choices = await readPresetRoster(host);
    if (this.active && this.host === host && choices !== undefined) { this.choices = choices; }
  }

  private currentId(): string { return this.accepted || this.presetId; }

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

  private optionText(label: ResourceStr): string {
    return typeof label === 'string' ? label :
      this.getUIContext().getHostContext()?.resourceManager.getStringSync(label.id) ?? '';
  }

  /** 候选表（含开发者工具过滤）→ Select 选项；副标题并进选项文案，勾选走 icon。 */
  private presetOptions(): SelectOption[] {
    return this.available().map((choice: DesktopAgentPresetChoice): SelectOption => {
      const name = this.optionText(desktopAgentPresetName(choice.id, choice.name));
      const hint = this.optionText(displayDescription(choice));
      return { value: hint.length > 0 ? name + ' · ' + hint : name,
        icon: this.currentId() === choice.id ? $r('app.media.dsh_dock_check') : undefined };
    });
  }

  private presetIndex(): number {
    const index = this.available().findIndex((choice: DesktopAgentPresetChoice): boolean =>
      choice.id === this.currentId());
    return index < 0 ? 0 : index;
  }

  private async select(choice: DesktopAgentPresetChoice): Promise<void> {
    const host = this.host;
    const owner = this.sessionId;
    if (!owner || !this.active || !this.editable || this.busy || host === undefined || this.currentId() === choice.id ||
        !desktopPresetVisible(choice.id, choice.name, this.developerTools)) { return; }
    this.busy = true;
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

  private pickPreset(index: number): void {
    const choices = this.available();
    if (index < 0 || index >= choices.length) { return; }
    this.select(choices[index]);
  }

  @Builder
  private Caption() {
    Image($r('app.media.dsh_agent_preset_outline')).width(14).height(14).supportSvg2(true)
      .draggable(false).accessibilityLevel('no')
    Text(this.currentName()).fontSize(13).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      .fontColor($r('sys.color.font_secondary')).flexShrink(1)
  }

  build() {
    Row() {
      if (this.editable) {
        if (this.choices.length > 0 && this.currentId()) {
          // WebUI 的 AgentPresetSeat：min-height 28、padding 0 8、radius-sm 8、gap 4、chevron 14
          // （AgentPresetSeat.module.css:18-35）；原生此前 30 / 6 / 7 / 6 / 11，五处同时偏小。
          Select(this.presetOptions())
            .key('desktopAgentPresetPicker')
            .selected(this.presetIndex())
            .value(this.optionText(this.currentName()))
            .font({ size: 13 })
            .height(28)
            .enabled(!this.busy && this.available().length > 0)
            .accessibilityText($r('app.string.desktop_a11y_agent_preset_picker'))
            .systemMaterial(controlMaterial())
            .menuSystemMaterial(dialogMaterial())
            .onSelect((index: number, _value: string): void => { this.pickPreset(index); })
        }
      } else {
        Row({ space: 6 }) { this.Caption() }
          .key('desktopAgentPresetLabel').accessibilityGroup(true)
      }
    }
  }
}
