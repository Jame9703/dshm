/**
 * 手机端子智能体模型策略子页（C03，对齐 WebUI SubagentModelSelectionFields）。
 *
 * 展示并编辑 `subagent-model-selection-settings`：允许自主选模型、候选白名单、默认模型（继承/指定）。
 * 只通过 save 回调提交（由 Shell 走 revision-fenced 的 settings/mutate），不直接接触连接。
 */
import {
  projectSubagentPolicy,
  subagentPolicyCandidates,
  subagentPolicyOps,
  subagentPolicyProblem,
  subagentRouteKey,
  toggleSubagentRoute,
  subagentRoutesCopy
} from 'appstate';
import type { ModelOption, SubagentModelCandidate, SubagentPolicyView, SubagentRoute } from 'appstate';
import { Light, RADIUS_CARD, RADIUS_TILE, neutralText, neutralTint } from './MobileTheme';

@Component
export struct MobileSubagentPolicy {
  @Prop @Watch('onHostChanged') hostPolicy: SubagentPolicyView =
    { enabled: false, allowedModels: [], defaultModel: undefined };
  @Prop @Watch('onHostChanged') catalog: ModelOption[] = [];
  @Prop @Watch('onActiveChanged') active: boolean = false;
  save: (draft: SubagentPolicyView) => Promise<string> = (_draft: SubagentPolicyView): Promise<string> => Promise.resolve('');

  @State private allowAuto: boolean = false;
  @State private allowed: SubagentRoute[] = [];
  @State private defaultKey: string = '';
  @State private busy: boolean = false;
  @State private note: string = '';
  @State private failed: boolean = false;

  private mounted: boolean = false;
  private opSerial: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    this.resetDraft();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.opSerial++;
  }

  private onHostChanged(): void {
    if (this.mounted && !this.busy) {
      this.resetDraft();
    }
  }

  private onActiveChanged(): void {
    if (this.mounted && this.active && !this.busy) {
      this.resetDraft();
    }
  }

  /** 用 Host 当前值重置草稿。 */
  private resetDraft(): void {
    const raw: SubagentPolicyView = {
      enabled: this.hostPolicy.enabled,
      allowedModels: this.hostPolicy.allowedModels,
      defaultModel: this.hostPolicy.defaultModel
    };
    const host: SubagentPolicyView = projectSubagentPolicy(raw);
    this.allowAuto = host.enabled;
    this.allowed = subagentRoutesCopy(host.allowedModels);
    this.defaultKey = host.defaultModel === undefined ? ''
      : subagentRouteKey(host.defaultModel.provider, host.defaultModel.model);
    this.note = '';
    this.failed = false;
  }

  private hostView(): SubagentPolicyView {
    return {
      enabled: this.hostPolicy.enabled,
      allowedModels: subagentRoutesCopy(this.hostPolicy.allowedModels),
      defaultModel: this.hostPolicy.defaultModel
    };
  }

  private draftDefault(): SubagentRoute | undefined {
    if (this.defaultKey.length === 0) {
      return undefined;
    }
    const rows = this.defaultCandidates();
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].key === this.defaultKey) {
        return { provider: rows[i].provider, model: rows[i].model };
      }
    }
    return undefined;
  }

  private draftView(): SubagentPolicyView {
    return { enabled: this.allowAuto, allowedModels: subagentRoutesCopy(this.allowed), defaultModel: this.draftDefault() };
  }

  /** 候选 = 模型目录 ∪ 已存白名单 ∪ 草稿白名单。 */
  private candidates() {
    const retained: SubagentRoute[] = [];
    for (let i = 0; i < this.hostPolicy.allowedModels.length; i++) {
      retained.push(this.hostPolicy.allowedModels[i]);
    }
    for (let i = 0; i < this.allowed.length; i++) {
      retained.push(this.allowed[i]);
    }
    const keys: string[] = [];
    for (let i = 0; i < this.allowed.length; i++) {
      keys.push(subagentRouteKey(this.allowed[i].provider, this.allowed[i].model));
    }
    return subagentPolicyCandidates(this.catalog, retained, keys);
  }

  /** 默认模型候选 = 模型目录 ∪ 已存默认 ∪ 草稿默认。 */
  private defaultCandidates() {
    const retained: SubagentRoute[] = [];
    if (this.hostPolicy.defaultModel !== undefined) {
      retained.push(this.hostPolicy.defaultModel);
    }
    const draft: SubagentRoute | undefined = this.draftDefaultWithoutRetained();
    if (draft !== undefined) {
      retained.push(draft);
    }
    return subagentPolicyCandidates(this.catalog, retained, []);
  }

  /** 在保留列表未算入草稿默认前，直接按 key 到目录里找（找不到则保留原已存路由）。 */
  private draftDefaultWithoutRetained(): SubagentRoute | undefined {
    if (this.defaultKey.length === 0) {
      return undefined;
    }
    for (let i = 0; i < this.catalog.length; i++) {
      const option: ModelOption = this.catalog[i];
      if (subagentRouteKey(option.provider, option.modelId) === this.defaultKey) {
        return { provider: option.provider, model: option.modelId };
      }
    }
    if (this.hostPolicy.defaultModel !== undefined
      && subagentRouteKey(this.hostPolicy.defaultModel.provider, this.hostPolicy.defaultModel.model) === this.defaultKey) {
      return this.hostPolicy.defaultModel;
    }
    return undefined;
  }

  /** 全部已存路由（白名单 + 默认），供草稿默认保留已下线路由。 */
  private retainedRoutes(): SubagentRoute[] {
    const retained: SubagentRoute[] = [];
    for (let i = 0; i < this.hostPolicy.allowedModels.length; i++) {
      retained.push(this.hostPolicy.allowedModels[i]);
    }
    for (let i = 0; i < this.allowed.length; i++) {
      retained.push(this.allowed[i]);
    }
    if (this.hostPolicy.defaultModel !== undefined) {
      retained.push(this.hostPolicy.defaultModel);
    }
    const found: SubagentRoute | undefined = this.draftDefaultWithoutRetained();
    if (found !== undefined) {
      retained.push(found);
    }
    return retained;
  }

  private defaultRows() {
    const keys: string[] = this.defaultKey.length === 0 ? [] : [this.defaultKey];
    return subagentPolicyCandidates(this.catalog, this.retainedRoutes(), keys);
  }

  private toggleEnabled(): void {
    if (this.busy) {
      return;
    }
    this.allowAuto = !this.allowAuto;
    this.note = '';
    this.failed = false;
  }

  private toggleCandidate(provider: string, model: string): void {
    if (this.busy || !this.allowAuto) {
      return;
    }
    this.allowed = toggleSubagentRoute(this.allowed, provider, model);
    this.note = '';
    this.failed = false;
  }

  private pickDefault(key: string): void {
    if (this.busy) {
      return;
    }
    this.defaultKey = key;
    this.note = '';
    this.failed = false;
  }

  private dirty(): boolean {
    return subagentPolicyOps(this.hostView(), this.draftView()).length > 0;
  }

  private saveDraft(): void {
    if (this.busy) {
      return;
    }
    const draft: SubagentPolicyView = this.draftView();
    const problem: string = subagentPolicyProblem(draft);
    if (problem.length > 0) {
      this.note = problem;
      this.failed = true;
      return;
    }
    if (!this.dirty()) {
      this.note = '没有需要保存的改动。';
      this.failed = false;
      return;
    }
    this.busy = true;
    this.note = '正在保存…';
    this.failed = false;
    const serial: number = ++this.opSerial;
    this.save(draft).then((error: string): void => {
      if (!this.mounted || serial !== this.opSerial) {
        return;
      }
      this.busy = false;
      if (error.length === 0) {
        this.note = '已保存：下一次委派起按新策略生效。';
        this.failed = false;
      } else {
        this.note = error;
        this.failed = true;
      }
    }).catch((err: Error): void => {
      if (!this.mounted || serial !== this.opSerial) {
        return;
      }
      this.busy = false;
      this.note = `保存失败：${err.message}`;
      this.failed = true;
    });
  }

  @Builder
  CandidateRow(provider: string, providerName: string, model: string, modelName: string, selected: boolean,
    available: boolean, forDefault: boolean, key: string) {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(forDefault && key.length === 0 ? '继承父会话模型' : modelName)
          .fontSize(14)
          .fontWeight(500)
          .fontColor(Light.TEXT)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
        if (!(forDefault && key.length === 0)) {
          Text(`${providerName} / ${model}${available ? '' : ' · 已不在目录中'}`)
            .fontSize(12)
            .fontColor(available ? Light.TEXT_TERTIARY : Light.WARNING)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
      }
      .alignItems(HorizontalAlign.Start)
      .layoutWeight(1)

      Text(selected ? '已选' : '未选')
        .fontSize(12)
        .fontWeight(600)
        .fontColor(selected ? Light.ACCENT : Light.TEXT_TERTIARY)
        .padding({ left: 10, right: 10, top: 5, bottom: 5 })
        .borderRadius(12)
        .backgroundColor(selected ? Light.ACCENT_SOFT : Light.SURFACE_MUTED)
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
    .opacity(forDefault || this.allowAuto || selected ? 1 : 0.55)
    .onClick((): void => {
      if (forDefault) {
        this.pickDefault(key);
      } else {
        this.toggleCandidate(provider, model);
      }
    })
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Text('子智能体在委派时是否可以使用指定模型：关闭时一律继承父会话路由；开启后只有白名单里的模型可选。修改在下一次委派生效。')
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_SECONDARY)
            .layoutWeight(1)
        }
        .width('100%')
        .padding(12)
        .borderRadius(RADIUS_TILE)
        .backgroundColor(Light.ACCENT_SOFT_2)

        Column({ space: 10 }) {
          Row({ space: 10 }) {
            Text('允许子智能体自主选模型')
              .fontSize(15)
              .fontWeight(600)
              .fontColor(Light.TEXT)
              .layoutWeight(1)
            Text(this.allowAuto ? '已开启' : '已关闭')
              .fontSize(13)
              .fontWeight(600)
              .fontColor(this.allowAuto ? Light.ACCENT : Light.TEXT_SECONDARY)
              .padding({ left: 12, right: 12, top: 7, bottom: 7 })
              .borderRadius(14)
              .backgroundColor(this.allowAuto ? Light.ACCENT_SOFT : Light.SURFACE_MUTED)
              .onClick((): void => { this.toggleEnabled(); })
          }
          .width('100%')
          .padding(14)
          .alignItems(VerticalAlign.Center)

          Divider().strokeWidth(0.8).color(Light.DIVIDER).margin({ left: 14, right: 14 })

          Text(this.allowAuto ? '候选白名单（点击勾选 / 取消）' : '候选白名单（先开启自主选模型再勾选）')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
            .padding({ left: 14, right: 14, top: 4 })

          if (this.candidates().length === 0) {
            Text('Host 尚未报告任何可用的模型目录；仍可选择继承父会话模型。')
              .fontSize(12)
              .fontColor(Light.TEXT_TERTIARY)
              .width('100%')
              .padding({ left: 14, right: 14, bottom: 10 })
          }
          ForEach(this.candidates(), (row: SubagentModelCandidate, index: number) => {
            this.CandidateRow(row.provider, row.providerName, row.model, row.modelName, row.selected, row.available, false, row.key)
          }, (row: SubagentModelCandidate, index: number) => `white:${row.key}`)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .alignItems(HorizontalAlign.Start)

        Column({ space: 10 }) {
          Text('子会话默认模型')
            .fontSize(12)
            .fontWeight(600)
            .fontColor(Light.TEXT_SECONDARY)
            .width('100%')
            .padding({ left: 14, right: 14, top: 12 })
          ForEach(this.defaultRows(), (row: SubagentModelCandidate, index: number) => {
            this.CandidateRow(row.provider, row.providerName, row.model, row.modelName, row.key === this.defaultKey, row.available, true, row.key)
          }, (row: SubagentModelCandidate, index: number) => `default:${row.key}`)
          Row() {
            Blank()
          }
          .width('100%')
          .height(0)
        }
        .width('100%')
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .alignItems(HorizontalAlign.Start)

        if (this.note.length > 0) {
          Text(this.note)
            .fontSize(12)
            .lineHeight(18)
            .fontColor(this.failed ? Light.DANGER : Light.TEXT_SECONDARY)
            .width('100%')
            .padding(12)
            .borderRadius(RADIUS_TILE)
            .backgroundColor(this.failed ? Light.DANGER_SOFT : Light.ACCENT_SOFT_2)
        }

        Row({ space: 10 }) {
          Button('还原')
            .fontSize(14)
            .height(44)
            .borderRadius(22)
            .layoutWeight(1)
            .fontColor(neutralText())
            .backgroundColor(neutralTint())
            .enabled(!this.busy)
            .onClick((): void => { this.resetDraft(); })
          Button(this.busy ? '正在保存…' : '保存')
            .fontSize(14)
            .fontWeight(600)
            .height(44)
            .borderRadius(22)
            .layoutWeight(1)
            .fontColor(Color.White)
            .backgroundColor(this.allowAuto ? Light.ACCENT : Light.TEXT_TERTIARY)
            .enabled(!this.busy)
            .onClick((): void => { this.saveDraft(); })
        }
        .width('100%')
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 4, bottom: 24 })
    }
    .width('100%')
    .height('100%')
    .align(Alignment.TopStart)
    .scrollBar(BarState.Off)
  }
}
