/**
 * 手机端网页搜索与获取设置子页（C04，对齐 WebUI `WebSearchCard`）。
 *
 * 编辑三个 Host 命名空间：`web`（搜索/获取提供方选择）、`web-deepseek-api`（DeepSeek
 * Search/Fetch API：结果数量、凭据方式、兼容端点与密钥引用）、`web-search-deepseek`
 * （旧版 Messages 搜索：密钥引用、兼容端点、最大使用次数）。
 * 只通过 save 回调提交（由 Shell 按命名空间逐个走 revision-fenced 的 settings/mutate），不直接接触连接。
 */
import {
  WEB_BILLINGS,
  WEB_COUNT_MAX,
  WEB_COUNT_MIN,
  WEB_COUNT_DEFAULT,
  WEB_MAX_USES_DEFAULT,
  WEB_MAX_USES_MIN,
  WEB_DEFAULT_API_KEY_REF,
  WEB_OFFICIAL_SEARCH_PROVIDERS,
  WEB_OFFICIAL_FETCH_PROVIDERS,
  copyWebSettings,
  parseWebInt,
  webBillingLabel,
  webSettingsPlan,
  webSettingsPlanCount,
  webSettingsProblem
} from 'appstate';
import type { WebSettingsView } from 'appstate';
import { Light, RADIUS_CARD, RADIUS_TILE, neutralText, neutralTint } from './MobileTheme';

@Component
export struct MobileWebSearchSettings {
  @Prop @Watch('onHostChanged') hostSettings: WebSettingsView = {
    searchProvider: '',
    fetchProvider: '',
    count: WEB_COUNT_DEFAULT,
    searchBilling: 'auto',
    fetchBilling: 'auto',
    searchBaseURL: '',
    searchApiKeyEnv: '',
    fetchBaseURL: '',
    fetchApiKeyEnv: '',
    legacyApiKeyEnv: WEB_DEFAULT_API_KEY_REF,
    legacyBaseURL: '',
    maxUses: WEB_MAX_USES_DEFAULT
  };
  @Prop @Watch('onActiveChanged') active: boolean = false;
  save: (draft: WebSettingsView) => Promise<string> = (_draft: WebSettingsView): Promise<string> => Promise.resolve('');

  @State private searchProvider: string = '';
  @State private fetchProvider: string = '';
  @State private countText: string = `${WEB_COUNT_DEFAULT}`;
  @State private searchBilling: string = 'auto';
  @State private fetchBilling: string = 'auto';
  @State private searchBaseURL: string = '';
  @State private searchApiKeyEnv: string = '';
  @State private fetchBaseURL: string = '';
  @State private fetchApiKeyEnv: string = '';
  @State private legacyApiKeyEnv: string = WEB_DEFAULT_API_KEY_REF;
  @State private legacyBaseURL: string = '';
  @State private maxUsesText: string = `${WEB_MAX_USES_DEFAULT}`;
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

  private hostView(): WebSettingsView {
    return copyWebSettings(this.hostSettings);
  }

  /** 用 Host 当前值重置草稿。 */
  private resetDraft(): void {
    const host: WebSettingsView = this.hostView();
    this.searchProvider = host.searchProvider;
    this.fetchProvider = host.fetchProvider;
    this.countText = `${host.count}`;
    this.searchBilling = host.searchBilling;
    this.fetchBilling = host.fetchBilling;
    this.searchBaseURL = host.searchBaseURL;
    this.searchApiKeyEnv = host.searchApiKeyEnv;
    this.fetchBaseURL = host.fetchBaseURL;
    this.fetchApiKeyEnv = host.fetchApiKeyEnv;
    this.legacyApiKeyEnv = host.legacyApiKeyEnv;
    this.legacyBaseURL = host.legacyBaseURL;
    this.maxUsesText = `${host.maxUses}`;
    this.note = '';
    this.failed = false;
  }

  private draftView(): WebSettingsView {
    return {
      searchProvider: this.searchProvider.trim(),
      fetchProvider: this.fetchProvider.trim(),
      count: parseWebInt(this.countText),
      searchBilling: this.searchBilling,
      fetchBilling: this.fetchBilling,
      searchBaseURL: this.searchBaseURL.trim(),
      searchApiKeyEnv: this.searchApiKeyEnv.trim(),
      fetchBaseURL: this.fetchBaseURL.trim(),
      fetchApiKeyEnv: this.fetchApiKeyEnv.trim(),
      legacyApiKeyEnv: this.legacyApiKeyEnv.trim(),
      legacyBaseURL: this.legacyBaseURL.trim(),
      maxUses: parseWebInt(this.maxUsesText)
    };
  }

  private setField(field: string, value: string): void {
    if (field === 'searchProvider') {
      this.searchProvider = value;
    } else if (field === 'fetchProvider') {
      this.fetchProvider = value;
    } else if (field === 'count') {
      this.countText = value;
    } else if (field === 'searchBaseURL') {
      this.searchBaseURL = value;
    } else if (field === 'searchApiKeyEnv') {
      this.searchApiKeyEnv = value;
    } else if (field === 'fetchBaseURL') {
      this.fetchBaseURL = value;
    } else if (field === 'fetchApiKeyEnv') {
      this.fetchApiKeyEnv = value;
    } else if (field === 'legacyApiKeyEnv') {
      this.legacyApiKeyEnv = value;
    } else if (field === 'legacyBaseURL') {
      this.legacyBaseURL = value;
    } else if (field === 'maxUses') {
      this.maxUsesText = value;
    }
    this.note = '';
    this.failed = false;
  }

  private setBilling(field: string, value: string): void {
    if (this.busy) {
      return;
    }
    if (field === 'searchBilling') {
      this.searchBilling = value;
    } else if (field === 'fetchBilling') {
      this.fetchBilling = value;
    }
    this.note = '';
    this.failed = false;
  }

  private dirty(): boolean {
    return webSettingsPlanCount(webSettingsPlan(this.hostView(), this.draftView())) > 0;
  }

  private saveDraft(): void {
    if (this.busy) {
      return;
    }
    const draft: WebSettingsView = this.draftView();
    const problem: string = webSettingsProblem(draft);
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
        this.note = '已保存：新的搜索与网页获取设置将在下一次调用生效。';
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
  Field(label: string, placeholder: string, value: string, field: string, hint: string) {
    Column({ space: 4 }) {
      Text(label)
        .fontSize(13)
        .fontWeight(600)
        .fontColor(Light.TEXT)
      TextInput({ text: value, placeholder: placeholder })
        .fontSize(14)
        .height(42)
        .borderRadius(12)
        .backgroundColor(Light.SURFACE_MUTED)
        .fontColor(Light.TEXT)
        .enabled(!this.busy)
        .onChange((next: string): void => { this.setField(field, next); })
      if (hint.length > 0) {
        Text(hint)
          .fontSize(11)
          .lineHeight(16)
          .fontColor(Light.TEXT_TERTIARY)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  BillingRow(label: string, field: string, current: string) {
    Column({ space: 6 }) {
      Text(label)
        .fontSize(13)
        .fontWeight(600)
        .fontColor(Light.TEXT)
      Row({ space: 8 }) {
        ForEach(WEB_BILLINGS, (billing: string) => {
          Text(webBillingLabel(billing))
            .fontSize(13)
            .fontWeight(current === billing ? 600 : 400)
            .fontColor(current === billing ? Light.ACCENT : Light.TEXT_SECONDARY)
            .padding({ left: 12, right: 12, top: 7, bottom: 7 })
            .borderRadius(14)
            .backgroundColor(current === billing ? Light.ACCENT_SOFT : Light.SURFACE_MUTED)
            .opacity(this.busy ? 0.6 : 1)
            .onClick((): void => { this.setBilling(field, billing); })
        }, (billing: string) => billing)
      }
      .width('100%')
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  SectionTitle(text: string) {
    Text(text)
      .fontSize(12)
      .fontWeight(600)
      .fontColor(Light.TEXT_SECONDARY)
      .width('100%')
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Text('在这里选择网页搜索与网页获取使用的提供方，并配置 DeepSeek Search/Fetch API 的结果数量、凭据方式和兼容端点，以及旧版 Messages 搜索的密钥引用与使用上限。密钥引用只写引用名，真实密钥在凭据管理中维护。')
            .fontSize(12)
            .lineHeight(18)
            .fontColor(Light.TEXT_SECONDARY)
            .layoutWeight(1)
        }
        .width('100%')
        .padding(12)
        .borderRadius(RADIUS_TILE)
        .backgroundColor(Light.ACCENT_SOFT_2)

        Column({ space: 12 }) {
          this.SectionTitle('搜索与获取提供方（web）')
          this.Field('搜索提供方', `留空 = 自动选择（官方：${WEB_OFFICIAL_SEARCH_PROVIDERS.join(' / ')}）`,
            this.searchProvider, 'searchProvider', '填写 Host 已注册的提供方 ID；留空表示自动选择。')
          this.Field('获取提供方', `留空 = 自动选择（官方：${WEB_OFFICIAL_FETCH_PROVIDERS.join(' / ')}）`,
            this.fetchProvider, 'fetchProvider', '填写 Host 已注册的提供方 ID；留空表示自动选择。')
        }
        .width('100%')
        .padding(14)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .alignItems(HorizontalAlign.Start)

        Column({ space: 12 }) {
          this.SectionTitle('DeepSeek Search / Fetch API（web-deepseek-api）')
          this.Field('每次搜索返回结果数量', `${WEB_COUNT_MIN}–${WEB_COUNT_MAX}，默认 ${WEB_COUNT_DEFAULT}`,
            this.countText, 'count', `整数 ${WEB_COUNT_MIN}–${WEB_COUNT_MAX}，默认 ${WEB_COUNT_DEFAULT}。`)
          this.BillingRow('Search API 凭据方式', 'searchBilling', this.searchBilling)
          this.BillingRow('Fetch API 凭据方式', 'fetchBilling', this.fetchBilling)
          this.Field('Search API 兼容端点（覆盖默认）', '留空 = 继承提供方默认端点',
            this.searchBaseURL, 'searchBaseURL', '可填 http:// 或 https:// 开头的完整地址；留空继承默认。')
          this.Field('Search API 密钥引用', '留空 = 继承提供方默认',
            this.searchApiKeyEnv, 'searchApiKeyEnv', '凭据引用名（如 DEEPSEEK_API_KEY），不是密钥本身。')
          this.Field('Fetch API 兼容端点（覆盖默认）', '留空 = 继承提供方默认端点',
            this.fetchBaseURL, 'fetchBaseURL', '可填 http:// 或 https:// 开头的完整地址；留空继承默认。')
          this.Field('Fetch API 密钥引用', '留空 = 继承提供方默认',
            this.fetchApiKeyEnv, 'fetchApiKeyEnv', '凭据引用名（如 DEEPSEEK_API_KEY），不是密钥本身。')
        }
        .width('100%')
        .padding(14)
        .borderRadius(RADIUS_CARD)
        .backgroundColor(Light.SURFACE_ELEVATED)
        .border({ width: 0.8, color: Light.BORDER })
        .alignItems(HorizontalAlign.Start)

        Column({ space: 12 }) {
          this.SectionTitle('旧版 Messages 搜索（web-search-deepseek）')
          this.Field('密钥引用', `留空 = 使用默认 ${WEB_DEFAULT_API_KEY_REF}`,
            this.legacyApiKeyEnv, 'legacyApiKeyEnv', `凭据引用名；留空恢复默认 ${WEB_DEFAULT_API_KEY_REF}。`)
          this.Field('Messages 兼容端点', '留空 = 继承提供方默认端点',
            this.legacyBaseURL, 'legacyBaseURL', '可填 http:// 或 https:// 开头的完整地址；留空继承默认。')
          this.Field('最大使用次数（maxUses）', `不小于 ${WEB_MAX_USES_MIN}，默认 ${WEB_MAX_USES_DEFAULT}`,
            this.maxUsesText, 'maxUses', `整数且不小于 ${WEB_MAX_USES_MIN}。`)
        }
        .width('100%')
        .padding(14)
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
            .backgroundColor(Light.ACCENT)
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
