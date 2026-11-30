import { projectModelCatalog } from 'appstate';
import type { ModelOption } from 'appstate';
import { openExternalUrl } from 'platform';
import { getArray, getBoolean, getField, getRecord, getString } from 'connection';
import { CREDENTIALS_DESCRIBE_ENDPOINT, CREDENTIALS_SET_ENDPOINT, MODEL_CATALOG_ENDPOINT, SETTINGS_CONFLICT, SETTINGS_DESCRIBE_ENDPOINT,
  SETTINGS_MUTATE_ENDPOINT } from 'dshcompat';
import { DesktopHostActions, desktopHostProblem } from './DesktopHostActions';
import { desktopMenuOptions } from './DesktopMenuOptions';
import { AGENT_LOOP_SETTINGS, BASH_SETTINGS, desktopPluginBillingLocked, desktopPluginBillingOverrides, desktopPluginField,
  desktopPluginPathOps,
  desktopPluginInteger, desktopSubagentAuthorization, desktopSubagentModelGroups, desktopSubagentRouteKey, desktopWebProviders,
  PWSH_SETTINGS, readDesktopPluginConfiguration, readDesktopPluginDocument, sameDesktopSubagentAuthorization,
  SUBAGENT_MODEL_SETTINGS, SUBAGENT_SETTINGS, WEB_API_SETTINGS,
  WEB_FETCH_API, WEB_LEGACY_SETTINGS, WEB_SEARCH_API, WEB_SEARCH_LEGACY, WEB_SETTINGS, WORKTREE_SETTINGS } from './DesktopPluginSettingsModel';
import type { DesktopPluginConfiguration, DesktopPluginDocument, DesktopPluginEdit, DesktopSubagentAuthorization,
  DesktopSubagentModel, DesktopSubagentModelGroup, DesktopSubagentRoute, DesktopWebProvider } from './DesktopPluginSettingsModel';

const WEB_SCOPE: string[] = [WEB_API_SETTINGS, WEB_LEGACY_SETTINGS, WEB_SETTINGS];
const SUBAGENT_SCOPE: string[] = [SUBAGENT_SETTINGS, SUBAGENT_MODEL_SETTINGS];
const SEARCH: string = 'searchProvider';
const FETCH: string = 'fetchProvider';

@Component
export struct DesktopPluginSettings {
  host?: DesktopHostActions;
  @Prop scope: string = '';
  @State private configuration: DesktopPluginConfiguration = { writable: false, documents: [] };
  @State private edits: DesktopPluginEdit[] = [];
  @State private providers?: Object = undefined;
  @State private keyDraft: string = '';
  @State private keyRef: string = '';
  @State private keyStatus: string = '';
  @State private keyWritable: boolean = false;
  @State private reading: boolean = false;
  @State private saving: boolean = false;
  @State private problem: string = '';
  @State private providerFailure: boolean = false;
  @State private searchGuideHovered: boolean = false;
  @State private subagentDraft?: DesktopSubagentAuthorization = undefined;
  @State private catalog: ModelOption[] = [];
  @State private catalogStatus: string = 'idle';
  @State private catalogPartial: boolean = false;
  @State private subagentHelp: string = '';
  @State private feedbackScope: string = '';
  private active: boolean = false;
  private credentialRead: number = 0;
  private providerRead: number = 0;
  private catalogQueued: boolean = false;
  private stopCatalogWatch?: () => void;

  aboutToAppear(): void {
    this.active = true;
    this.stopCatalogWatch = this.host?.watchModelCatalog((): void => {
      if (this.subagentAuthorization().enabled) { this.loadCatalog(); }
      else if (this.catalogStatus !== 'loading') { this.catalogStatus = 'idle'; }
    });
    this.load();
  }

  aboutToDisappear(): void {
    this.active = false;
    this.credentialRead++;
    this.providerRead++;
    this.keyDraft = '';
    this.stopCatalogWatch?.();
  }

  private document(namespace: string): DesktopPluginDocument | undefined {
    return this.configuration.documents.find((row: DesktopPluginDocument): boolean => row.id === namespace);
  }

  private foundEdit(namespace: string, field: string): DesktopPluginEdit | undefined {
    return this.edits.find((edit: DesktopPluginEdit): boolean => edit.namespace === namespace && edit.field === field);
  }

  private field(namespace: string, name: string): string {
    const document = this.document(namespace);
    const edit = this.foundEdit(namespace, name);
    if (edit === undefined) { return desktopPluginField(document, name); }
    if (edit.value !== undefined) { return String(edit.value); }
    const base = getField(document?.base, name);
    return typeof base === 'string' || typeof base === 'number' ? String(base) : '';
  }

  private overridden(namespace: string, field: string): boolean {
    const edit = this.foundEdit(namespace, field);
    return edit !== undefined ? edit.value !== undefined : getField(this.document(namespace)?.user, field) !== undefined;
  }

  private stage(namespace: string, field: string, value?: Object): void {
    const next = this.edits.filter((edit: DesktopPluginEdit): boolean => edit.namespace !== namespace || edit.field !== field);
    const document = this.document(namespace);
    const changed = value === undefined ? getField(document?.user, field) !== undefined :
      String(value) !== desktopPluginField(document, field);
    if (changed) { next.push({ namespace: namespace, field: field, value: value }); }
    this.edits = next;
  }

  private choose(namespace: string, field: string, value: string, fallback: string = ''): void {
    const base = getString(this.document(namespace)?.base, field) ?? fallback;
    this.stage(namespace, field, value && value !== base ? value : undefined);
    if (field === SEARCH) { this.loadCredential(); }
  }

  private async readConfiguration(): Promise<boolean> {
    const result = await this.host?.call(SETTINGS_DESCRIBE_ENDPOINT);
    if (!this.active) { return false; }
    if (result?.ok !== true) {
      this.feedbackScope = '';
      this.problem = result === undefined ? '工作区尚未连接' : desktopHostProblem(result);
      this.configuration = { writable: false, documents: this.configuration.documents };
      return false;
    }
    this.configuration = readDesktopPluginConfiguration(result.value, this.scope);
    if (!this.subagentChanged()) { this.subagentDraft = undefined; }
    return true;
  }

  private async load(): Promise<void> {
    if (this.reading || this.saving) { return; }
    this.problem = '';
    this.feedbackScope = '';
    this.reading = true;
    if (await this.readConfiguration()) {
      if (this.document(WEB_SETTINGS) !== undefined) {
        await this.readProviders();
        if (!this.active) { return; }
      }
      this.loadCredential();
      if (this.subagentAuthorization().enabled) { this.loadCatalog(); }
    }
    if (this.active) { this.reading = false; }
  }

  private async readProviders(): Promise<void> {
    const host = this.host;
    if (!this.active || host === undefined || this.document(WEB_SETTINGS) === undefined) { return; }
    const version = ++this.providerRead;
    const result = await host.call('web/listProviders').catch((): undefined => undefined);
    if (!this.active || this.host !== host || version !== this.providerRead || this.document(WEB_SETTINGS) === undefined) { return; }
    if (result?.ok === true) { this.providers = result.value; }
    this.providerFailure = result?.ok !== true;
  }

  private legacyRef(): string {
    return this.field(WEB_SETTINGS, SEARCH) === WEB_SEARCH_LEGACY && this.document(WEB_LEGACY_SETTINGS) !== undefined ?
      desktopPluginField(this.document(WEB_LEGACY_SETTINGS), 'apiKeyEnv') || 'DEEPSEEK_API_KEY' : '';
  }

  private async loadCredential(): Promise<void> {
    const ref = this.legacyRef();
    if (ref !== this.keyRef) { this.keyDraft = ''; }
    this.keyRef = ref;
    this.keyWritable = false;
    this.keyStatus = '';
    const revision = ++this.credentialRead;
    if (!ref) { return; }
    const result = await this.host?.call(CREDENTIALS_DESCRIBE_ENDPOINT, { 'refs': [ref] });
    if (!this.active || revision !== this.credentialRead) { return; }
    if (result?.ok !== true) { this.keyStatus = '无法读取密钥状态'; return; }
    const view = getRecord(result.value, ref);
    this.keyStatus = getBoolean(view, 'configured') === true ? '已配置密钥' : '未配置密钥';
    this.keyWritable = getBoolean(view, 'writable') !== false;
  }

  private canEdit(): boolean {
    return this.configuration.writable && !this.reading && !this.saving;
  }

  private subagentAuthorization(): DesktopSubagentAuthorization {
    return this.subagentDraft ?? desktopSubagentAuthorization(this.document(SUBAGENT_MODEL_SETTINGS));
  }

  private subagentChanged(): boolean {
    return this.subagentDraft !== undefined && !sameDesktopSubagentAuthorization(this.subagentDraft,
      desktopSubagentAuthorization(this.document(SUBAGENT_MODEL_SETTINGS)));
  }

  private subagentConflicted(): boolean {
    return this.subagentChanged() && this.subagentDraft?.revision !== this.document(SUBAGENT_MODEL_SETTINGS)?.revision;
  }

  private subagentGroups(): DesktopSubagentModelGroup[] {
    const stored = desktopSubagentAuthorization(this.document(SUBAGENT_MODEL_SETTINGS));
    return desktopSubagentModelGroups(this.catalog, stored.routes, this.subagentDraft?.routes ?? []);
  }

  private subagentSelected(key: string): boolean {
    return this.subagentAuthorization().routes.some((route: DesktopSubagentRoute): boolean =>
      desktopSubagentRouteKey(route) === key);
  }

  private stageSubagent(enabled: boolean, routes: DesktopSubagentRoute[]): void {
    const current = this.subagentAuthorization();
    this.subagentDraft = { enabled: enabled, routes: routes, revision: current.revision };
    if (!this.subagentChanged()) { this.subagentDraft = undefined; }
    this.feedbackScope = SUBAGENT_SETTINGS;
    this.problem = '';
    if (enabled && this.catalogStatus === 'idle') { this.loadCatalog(); }
  }

  private selectSubagent(candidate: DesktopSubagentModel, selected: boolean): void {
    if (!this.canEdit() || this.subagentSelected(candidate.key) === selected) { return; }
    const routes = this.subagentAuthorization().routes;
    const next = selected ? routes.concat([candidate.route]) : routes.filter((route: DesktopSubagentRoute): boolean =>
      desktopSubagentRouteKey(route) !== candidate.key);
    this.stageSubagent(true, next);
  }

  private discardSubagent(): void {
    this.subagentDraft = undefined;
    this.edits = this.edits.filter((edit: DesktopPluginEdit): boolean => edit.namespace !== SUBAGENT_SETTINGS);
    this.problem = '';
    if (this.subagentAuthorization().enabled && this.catalogStatus === 'idle') { this.loadCatalog(); }
  }

  private async loadCatalog(): Promise<void> {
    if (this.catalogStatus === 'loading') { this.catalogQueued = true; return; }
    this.catalogStatus = 'loading';
    const result = await this.host?.call(MODEL_CATALOG_ENDPOINT);
    if (!this.active) { return; }
    if (!this.subagentAuthorization().enabled) {
      this.catalogStatus = 'idle';
      this.catalogQueued = false;
      return;
    }
    if (result?.ok === true) {
      this.catalog = projectModelCatalog(result.value);
      this.catalogPartial = (getArray(result.value, 'failures')?.length ?? 0) > 0;
    }
    this.catalogStatus = result?.ok === true ? 'ready' : 'error';
    if (this.catalogQueued) {
      this.catalogQueued = false;
      if (this.subagentAuthorization().enabled) { this.loadCatalog(); }
    }
  }

  private normalized(edit: DesktopPluginEdit): DesktopPluginEdit | undefined {
    const raw = edit.value;
    if (raw === undefined || edit.namespace === WEB_SETTINGS || edit.field.endsWith('Billing') ||
      (edit.namespace === WORKTREE_SETTINGS && typeof raw === 'boolean')) { return edit; }
    const text = String(raw).trim();
    const webLimit = this.webLimit(edit.namespace, edit.field);
    if (webLimit !== undefined) {
      const value = text ? Number(text) : undefined;
      return value !== undefined && (!Number.isInteger(value) || value < 1 || value > webLimit) ? undefined :
        { namespace: edit.namespace, field: edit.field, value: value };
    }
    if (edit.field === 'baseURL') {
      return text && !new RegExp('^https?://[^\\s/]+(?:/[^\\s]*)?$', 'i').test(text) ? undefined :
        { namespace: edit.namespace, field: edit.field, value: text || undefined };
    }
    const number = desktopPluginInteger(text, edit.field === 'count' ? 50 : Number.MAX_SAFE_INTEGER,
      edit.namespace === SUBAGENT_SETTINGS && edit.field === 'maxDepth' ? 0 : 1);
    return text && number === undefined ? undefined :
      { namespace: edit.namespace, field: edit.field, value: number };
  }

  private webLimit(namespace: string, field: string): number | undefined {
    if (namespace === WEB_API_SETTINGS && field === 'count') { return 50; }
    if (namespace === WEB_LEGACY_SETTINGS && field === 'maxUses') { return Number.POSITIVE_INFINITY; }
    return undefined;
  }

  private invalidWebLimit(namespace: string, field: string): boolean {
    if (this.webLimit(namespace, field) === undefined) { return false; }
    const edit = this.foundEdit(namespace, field);
    return edit !== undefined && this.normalized(edit) === undefined;
  }

  private invalidWebLimits(): boolean {
    return this.invalidWebLimit(WEB_API_SETTINGS, 'count') || this.invalidWebLimit(WEB_LEGACY_SETTINGS, 'maxUses');
  }

  private canChooseWebProvider(): boolean { return this.canEdit() && !this.invalidWebLimits(); }

  private hasDraft(namespaces: string[]): boolean {
    return this.edits.some((edit: DesktopPluginEdit): boolean => namespaces.includes(edit.namespace)) ||
      (namespaces.includes(WEB_SETTINGS) && !!this.keyDraft.trim()) ||
      (namespaces.includes(SUBAGENT_MODEL_SETTINGS) && this.subagentChanged());
  }

  private async save(namespaces: string[]): Promise<void> {
    const host = this.host;
    if (host === undefined || !this.canEdit() || !this.hasDraft(namespaces) ||
      (namespaces.includes(WEB_SETTINGS) && this.invalidWebLimits())) { return; }
    const pending: DesktopPluginEdit[] = [];
    this.feedbackScope = namespaces[0];
    this.problem = '';
    const subagent = namespaces.includes(SUBAGENT_MODEL_SETTINGS) && this.subagentChanged() ? this.subagentDraft : undefined;
    if (subagent !== undefined) {
      if (this.subagentConflicted() || (subagent.enabled && subagent.routes.length === 0)) { return; }
      pending.push({ namespace: SUBAGENT_MODEL_SETTINGS, field: 'enabled', value: subagent.enabled },
        { namespace: SUBAGENT_MODEL_SETTINGS, field: 'allowedModels', value: subagent.routes });
    }
    for (const edit of this.edits.filter((item: DesktopPluginEdit): boolean => namespaces.includes(item.namespace))) {
      if (edit.field.endsWith('Billing') && desktopPluginBillingLocked(this.document(WEB_API_SETTINGS), edit.field.slice(0, -7))) {
        this.problem = '高级配置已覆盖计费方式，请恢复该项后再保存。';
        return;
      }
      const value = this.normalized(edit);
      if (value === undefined) {
        this.problem = edit.field === 'baseURL' ? '请填写有效的 HTTP 或 HTTPS 地址。' :
          (edit.field === 'count' ? '请输入 1 至 50 的整数。' :
            edit.field === 'maxDepth' ? '请输入不小于 0 的整数。' : '请输入正整数。');
        return;
      }
      pending.push(value);
    }
    const key = namespaces.includes(WEB_SETTINGS) ? this.keyDraft.trim() : '';
    const keyRef = this.keyRef;
    if (key && (!this.keyWritable || !keyRef || keyRef !== this.legacyRef())) { return; }
    this.saving = true;
    let problem = '';
    let needsRefresh = false;
    let conflict = false;
    for (const ns of namespaces) {
      if (ns === WEB_SETTINGS && key) {
        const result = await host.call(CREDENTIALS_SET_ENDPOINT, { 'ref': keyRef, 'value': key });
        if (!this.active) { return; }
        if (!result.ok) { problem = '无法保存 API Key，请重试。'; break; }
        this.keyDraft = '';
      }
      const ops = desktopPluginPathOps(pending, ns);
      const document = this.document(ns);
      if (ops.length === 0) { continue; }
      if (document === undefined) { problem = '该插件配置已不可用，请刷新。'; break; }
      const result = await host.call(SETTINGS_MUTATE_ENDPOINT, { 'ns': ns, 'expectedRevision': document.revision, 'ops': ops });
      if (!this.active) { return; }
      if (!result.ok) {
        conflict = result.error?.code === SETTINGS_CONFLICT;
        needsRefresh = needsRefresh || conflict;
        problem = desktopHostProblem(result);
        break;
      }
      const saved = readDesktopPluginDocument(result.value);
      if (saved === undefined || saved.id !== ns) {
        needsRefresh = true;
      } else {
        const documents = this.configuration.documents.map((row: DesktopPluginDocument): DesktopPluginDocument =>
          row.id === ns ? saved : row);
        this.configuration = { writable: this.configuration.writable, documents: documents };
      }
      this.edits = this.edits.filter((edit: DesktopPluginEdit): boolean => edit.namespace !== ns);
      if (ns === SUBAGENT_MODEL_SETTINGS) { this.subagentDraft = undefined; }
    }
    const read = !needsRefresh || await this.readConfiguration();
    if (!this.active) { return; }
    this.saving = false;
    if (read) { this.problem = conflict ? '设置已在其他客户端修改，已读取最新值。请核对后再保存。' : problem || '已保存'; }
    if (namespaces.includes(WEB_SETTINGS)) { this.loadCredential(); }
  }

  private providerChoices(capability: string, field: string): MenuElement[] {
    const selected = this.field(WEB_SETTINGS, field);
    const items: MenuElement[] = [];
    if (this.providerAllowsAutomatic(field)) {
      items.push({ value: $r('app.string.desktop_web_provider_automatic'), action: (): void => {
        if (this.canChooseWebProvider() && this.providerAllowsAutomatic(field) && this.field(WEB_SETTINGS, field)) {
          this.choose(WEB_SETTINGS, field, '');
        }
      } });
    }
    const registered = desktopWebProviders(this.providers, capability);
    for (const row of registered) {
      items.push({ value: row.title, action: (): void => {
        if (this.canChooseWebProvider() && row.id !== selected) { this.choose(WEB_SETTINGS, field, row.id); }
      } });
    }
    if (selected && !registered.some((row: DesktopWebProvider): boolean => row.id === selected)) {
      items.push({ value: this.providerName(capability, field), action: (): void => {} });
    }
    return items;
  }

  private providerAllowsAutomatic(field: string): boolean {
    return getField(this.document(WEB_SETTINGS)?.base, field) === undefined;
  }

  private providerName(capability: string, field: string): ResourceStr {
    const selected = this.field(WEB_SETTINGS, field);
    if (!selected) { return $r('app.string.desktop_web_provider_automatic'); }
    const provider = desktopWebProviders(this.providers, capability)
      .find((row: DesktopWebProvider): boolean => row.id === selected);
    return provider?.title ?? (this.providers === undefined ? selected : selected + '（未加载）');
  }

  private automaticWebSearch(): boolean {
    return this.providerAllowsAutomatic(SEARCH) && this.field(WEB_SETTINGS, SEARCH) === '';
  }

  private showsWebSearchGuide(): boolean {
    return this.automaticWebSearch() || (this.field(WEB_SETTINGS, SEARCH) === WEB_SEARCH_API &&
      (this.providers === undefined || desktopWebProviders(this.providers, 'search')
        .some((provider: DesktopWebProvider): boolean => provider.id === WEB_SEARCH_API)));
  }

  private openWebSearchGuide(): void {
    if (!this.active || !this.showsWebSearchGuide()) { return; }
    const destination = this.getUIContext().getHostContext()?.resourceManager
      .getStringSync($r('app.string.desktop_web_search_guide_url')) ?? '';
    if (destination) { openExternalUrl(destination); }
  }

  private billingChoices(capability: string): MenuElement[] {
    const field = capability + 'Billing';
    return ['auto', 'account', 'api-key'].map((mode: string): MenuElement => ({
      value: this.billingLabel(mode), action: (): void => {
        const current = this.field(WEB_API_SETTINGS, field) || 'auto';
        if (this.canEdit() && current !== mode && !desktopPluginBillingLocked(this.document(WEB_API_SETTINGS), capability)) {
          this.choose(WEB_API_SETTINGS, field, mode, 'auto');
        }
      }
    }));
  }

  private billingLabel(mode: string): Resource {
    if (mode === 'account') { return $r('app.string.desktop_web_billing_account'); }
    if (mode === 'api-key') { return $r('app.string.desktop_web_billing_api_key'); }
    return $r('app.string.desktop_web_billing_auto');
  }

  private billingHint(mode: string): Resource {
    if (mode === 'account') { return $r('app.string.desktop_web_billing_account_hint'); }
    if (mode === 'api-key') { return $r('app.string.desktop_web_billing_api_key_hint'); }
    return $r('app.string.desktop_web_billing_auto_hint');
  }

  private billingOverrideFields(capability: string): string {
    const separator = this.getUIContext().getHostContext()?.resourceManager
      .getStringSync($r('app.string.desktop_web_billing_separator')) ?? '、';
    return desktopPluginBillingOverrides(this.document(WEB_API_SETTINGS), capability).join(separator);
  }

  @Builder
  private LimitExplanation(field: string) {
    Column({ space: 8 }) {
      if (field === 'maxDepth') {
        Text('限制 Agent 创建子智能体的递归层级。').fontSize(13)
        Text('0 禁用子智能体\n1 仅允许主 Agent 创建子智能体').fontSize(13)
        Text('如果某个工具单独设置了最大递归深度，以该工具的设置为准。').fontSize(13)
      } else {
        Text('同一主 Agent 下，所有递归层级同时存活的子智能体总数，主 Agent 不计入。达到上限时，新的启动请求会被拒绝。')
          .fontSize(13)
      }
    }.width(300).padding(14).alignItems(HorizontalAlign.Start)
  }

  @Builder
  private LimitHelp(field: string, label: string) {
    Button({ buttonStyle: ButtonStyleMode.TEXTUAL }) {
      SymbolGlyph($r('sys.symbol.questionmark_circle')).fontSize(15)
    }.width(28).height(28).padding(0).focusOnTouch(false).accessibilityText(label + '说明')
      .key('pluginSettingHelp-' + field)
      .onClick((): void => { this.subagentHelp = this.subagentHelp === field ? '' : field; })
      .bindPopup(this.subagentHelp === field, { builder: this.LimitExplanation(field), placement: Placement.Bottom,
        systemMaterial: desktopMenuOptions(Placement.Bottom).systemMaterial,
        onStateChange: (event): void => {
          if (!event.isVisible && this.subagentHelp === field) { this.subagentHelp = ''; }
        } })
  }

  @Builder
  private Field(namespace: string, field: string, label: ResourceStr, number: boolean = true, hint?: Resource) {
    Column({ space: 5 }) {
      Row({ space: 8 }) {
        Text(label).fontSize(14)
        if (namespace === SUBAGENT_SETTINGS && typeof label === 'string') { this.LimitHelp(field, label) }
        if (hint !== undefined && this.overridden(namespace, field)) {
          Text($r('app.string.desktop_shell_settings_overridden')).key('pluginSettingOverridden-' + field)
            .fontSize(12).fontColor($r('sys.color.font_secondary')).backgroundColor($r('app.color.workspace_canvas'))
            .padding({ left: 7, right: 7, top: 3, bottom: 3 }).borderRadius(6)
        }
        Blank()
        if (this.overridden(namespace, field)) {
          Button(hint === undefined ? '恢复默认' : $r('app.string.desktop_shell_settings_reset'),
            { buttonStyle: ButtonStyleMode.TEXTUAL }).fontSize(12).enabled(this.canEdit())
            .key('pluginSettingReset-' + field).onClick((): void => { this.stage(namespace, field); })
        }
      }.width('100%')
      TextInput({ text: this.field(namespace, field), placeholder: '使用默认值' })
        .key('pluginSetting-' + field).width('100%').height(36).fontSize(14).enabled(this.canEdit())
        .type(number ? InputType.Number : InputType.Normal)
        .onChange((text: string): void => {
          if (text !== this.field(namespace, field)) { this.stage(namespace, field, text); }
        })
      if (this.invalidWebLimit(namespace, field)) {
        Text(field === 'count' ? $r('app.string.desktop_web_invalid_count') : $r('app.string.desktop_web_invalid_max_uses'))
          .key('pluginSettingInvalid-' + field).fontSize(12).fontColor($r('app.color.workspace_status_error')).width('100%')
      }
      if (this.foundEdit(namespace, field) !== undefined) {
        Text('当前生效：' + (desktopPluginField(this.document(namespace), field) || '默认值'))
          .fontSize(12).fontColor($r('sys.color.font_secondary'))
      }
      if (hint !== undefined) {
        Text(hint).key('pluginSettingFieldHint-' + field).fontSize(12).lineHeight(18).width('100%')
          .fontColor($r('sys.color.font_secondary'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private Save(namespaces: string[], key: string) {
    Row() {
      Blank()
      Button(this.saving ? '保存中…' : '保存').key(key).enabled(this.canEdit() && this.hasDraft(namespaces) &&
        (!namespaces.includes(WEB_SETTINGS) || !this.invalidWebLimits()))
        .onClick((): void => { this.save(namespaces); })
    }.width('100%')
  }

  @Builder
  private Provider(capability: string, field: string, title: string) {
    Column({ space: 5 }) {
      Text(title).fontSize(14).width('100%')
      Button(this.providerName(capability, field), { buttonStyle: ButtonStyleMode.TEXTUAL })
        .key('pluginSetting-' + field).enabled(this.canChooseWebProvider())
        .bindMenu(this.providerChoices(capability, field), desktopMenuOptions(Placement.BottomLeft))
      if (capability === 'search' && this.automaticWebSearch()) {
        Text($r('app.string.desktop_web_search_automatic_hint')).key('pluginSettingWebSearchAutomaticHint')
          .fontSize(13).lineHeight(20).fontColor($r('sys.color.font_secondary')).width('100%')
      }
      if (capability === 'search' && this.showsWebSearchGuide()) {
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Text($r('app.string.desktop_web_search_guide')).fontSize(13).lineHeight(22).fontColor($r('sys.color.brand'))
            .decoration({ type: this.searchGuideHovered ? TextDecorationType.Underline : TextDecorationType.None })
        }.key('pluginSettingWebSearchGuide').height(22).padding(0).backgroundColor(Color.Transparent)
          .accessibilityRole(AccessibilityRoleType.HYPERLINK).onHover((hovered: boolean): void => { this.searchGuideHovered = hovered; })
          .onClick((): void => { this.openWebSearchGuide(); })
      }
      if (this.providerFailure) {
        Row({ space: 8 }) {
          Text($r('app.string.desktop_web_provider_read_failed')).key('pluginSettingProviderFailure-' + field)
            .fontSize(13).fontColor($r('sys.color.font_secondary')).layoutWeight(1)
          Button($r('app.string.desktop_web_provider_retry'), { buttonStyle: ButtonStyleMode.NORMAL })
            .key('pluginSettingProviderRetry-' + field).height(30).fontSize(13)
            .onClick((): void => { this.readProviders(); })
        }.width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private Billing(capability: string) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_web_billing')).fontSize(14).fontWeight(FontWeight.Medium)
        if (desktopPluginBillingLocked(this.document(WEB_API_SETTINGS), capability)) {
          Text($r('app.string.desktop_web_billing_override', this.billingOverrideFields(capability)))
            .key('pluginSettingBillingOverride-' + capability).fontSize(12).layoutWeight(1)
            .fontColor($r('sys.color.font_secondary')).padding({ left: 7, right: 7, top: 3, bottom: 3 })
            .backgroundColor($r('app.color.workspace_canvas')).borderRadius(6)
        }
      }.width('100%')
      Row({ space: 8 }) {
        Button(this.billingLabel(this.field(WEB_API_SETTINGS, capability + 'Billing')), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('pluginSetting-' + capability + 'Billing')
          .enabled(this.canEdit() && !desktopPluginBillingLocked(this.document(WEB_API_SETTINGS), capability))
          .bindMenu(this.billingChoices(capability), desktopMenuOptions(Placement.BottomLeft))
        if (desktopPluginBillingLocked(this.document(WEB_API_SETTINGS), capability) &&
          this.foundEdit(WEB_API_SETTINGS, capability + 'Billing') !== undefined) {
          Button('撤销修改', { buttonStyle: ButtonStyleMode.TEXTUAL }).onClick((): void => {
            this.stage(WEB_API_SETTINGS, capability + 'Billing',
              desktopPluginField(this.document(WEB_API_SETTINGS), capability + 'Billing'));
          })
        }
      }.width('100%')
      Text(this.billingHint(this.field(WEB_API_SETTINGS, capability + 'Billing')))
        .key('pluginSettingBillingHint-' + capability).fontSize(12).lineHeight(18).width('100%')
        .fontColor($r('sys.color.font_secondary'))
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private WebCard() {
    Column({ space: 12 }) {
      Text('网页搜索与获取').fontSize(17).fontWeight(FontWeight.Medium).width('100%')
      this.Provider('search', SEARCH, '网页搜索提供方')
      if (this.field(WEB_SETTINGS, SEARCH) === WEB_SEARCH_API && this.document(WEB_API_SETTINGS) !== undefined) {
        this.Billing('search')
        this.Field(WEB_API_SETTINGS, 'count', '每次搜索结果数（1–50）')
      } else if (this.legacyRef()) {
        Row({ space: 8 }) {
          Text('API Key').fontSize(14)
          Text(this.keyStatus).fontSize(12).fontColor($r('sys.color.font_secondary'))
        }.width('100%')
        TextInput({ text: this.keyDraft, placeholder: '输入新的 API Key' }).key('pluginSetting-legacyApiKey')
          .type(InputType.Password).showPasswordIcon(false).enabled(this.canEdit() && this.keyWritable)
          .onChange((value: string): void => { this.keyDraft = value; })
        this.Field(WEB_LEGACY_SETTINGS, 'baseURL', 'Base URL', false)
        this.Field(WEB_LEGACY_SETTINGS, 'maxUses', '单次请求最多搜索次数')
      }
      this.Provider('fetch', FETCH, '网页获取提供方')
      if (this.field(WEB_SETTINGS, FETCH) === WEB_FETCH_API && this.document(WEB_API_SETTINGS) !== undefined) {
        this.Billing('fetch')
      }
      this.Save(WEB_SCOPE, 'pluginSettingsSave-web')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).borderRadius(12)
      .backgroundColor($r('app.color.workspace_panel'))
  }

  @Builder
  private ShellCard(namespace: string) {
    Column({ space: 12 }) {
      if (!this.scope) {
        Text($r('app.string.desktop_shell_settings_title')).fontSize(17).fontWeight(FontWeight.Medium).width('100%')
      }
      this.Field(namespace, 'timeoutMs', $r('app.string.desktop_shell_settings_timeout'), true,
        $r('app.string.desktop_shell_settings_timeout_hint'))
      this.Field(namespace, 'maxOutputBytes', $r('app.string.desktop_shell_settings_output'), true,
        $r('app.string.desktop_shell_settings_output_hint'))
      this.Save([namespace], 'pluginSettingsSave-shell')
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).borderRadius(12)
      .backgroundColor($r('app.color.workspace_panel'))
  }

  @Builder
  private SubagentModels() {
    Column({ space: 10 }) {
      Text('模型选择').fontSize(15).fontWeight(FontWeight.Medium)
      Row({ space: 12 }) {
        Text('允许 Agent 为子智能体选择模型').fontSize(14).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.subagentAuthorization().enabled })
          .key('pluginSetting-subagentModelToggle').accessibilityText('允许 Agent 为子智能体选择模型')
          .enabled(this.canEdit()).onChange((enabled: boolean): void => {
            const current = this.subagentAuthorization();
            if (this.canEdit() && current.enabled !== enabled) { this.stageSubagent(enabled, current.routes); }
          })
      }.width('100%')
      if (this.subagentAuthorization().enabled) {
        Text('开启后，Agent 可以从下方授权模型中，为每个子智能体选择提供方、模型和推理强度。修改会立即对所有会话生效。')
          .fontSize(13).fontColor($r('sys.color.font_secondary'))
        if (this.catalogStatus === 'loading') { Text('正在加载模型…').fontSize(13) }
        if (this.catalogStatus === 'error') {
          Row({ space: 8 }) {
            Text('无法加载模型。').fontSize(13)
            Button('重试', { buttonStyle: ButtonStyleMode.TEXTUAL }).enabled(!this.saving)
              .onClick((): void => { this.loadCatalog(); })
          }
        }
        if (this.catalogPartial) { Text('部分模型提供方暂时无法加载。').fontSize(13) }
        if (this.subagentGroups().length > 0) { Text('Agent 可选择的模型').fontSize(13).fontWeight(FontWeight.Medium) }
        else if (this.catalogStatus === 'ready') { Text('当前没有模型提供方公布模型。').fontSize(13) }
        ForEach(this.subagentGroups(), (group: DesktopSubagentModelGroup) => {
          Column({ space: 8 }) {
            Text(group.title).fontSize(13).fontWeight(FontWeight.Medium)
            ForEach(group.models, (candidate: DesktopSubagentModel) => {
              Row({ space: 10 }) {
                Checkbox({ name: candidate.key }).select(this.subagentSelected(candidate.key))
                  .key('pluginSetting-subagentModel-' + candidate.route.provider + '/' + candidate.route.model)
                  .accessibilityText(candidate.providerName + ' ' + candidate.name).enabled(this.canEdit())
                  .onChange((selected: boolean): void => { this.selectSubagent(candidate, selected); })
                Column({ space: 2 }) {
                  Text(candidate.name).fontSize(14)
                  Text(candidate.providerName + ' · ' + candidate.route.provider + '/' + candidate.route.model)
                    .fontSize(12).fontColor($r('sys.color.font_secondary'))
                }.alignItems(HorizontalAlign.Start).layoutWeight(1)
                if (!candidate.available) { Text('当前不可用').fontSize(12).fontColor($r('sys.color.font_secondary')) }
              }.width('100%')
            }, (candidate: DesktopSubagentModel): string => candidate.key)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }, (group: DesktopSubagentModelGroup): string => group.key)
        if (this.subagentAuthorization().routes.length === 0) {
          Text('保存前请至少选择一个模型。').fontSize(13).fontColor($r('sys.color.warning'))
        }
      } else {
        Text('子智能体使用现有默认模型，或继承父 Agent 的模型。已保存的模型选择会保留。')
          .fontSize(13).fontColor($r('sys.color.font_secondary'))
      }
      if (this.subagentConflicted()) {
        Text('设置已在其他位置更新。请放弃修改后重试。').fontSize(13).fontColor($r('sys.color.warning'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private SubagentCard() {
    Column({ space: 12 }) {
      Text('子智能体').fontSize(17).fontWeight(FontWeight.Medium)
      if (this.document(SUBAGENT_SETTINGS) !== undefined) {
        Text('运行限制').fontSize(15).fontWeight(FontWeight.Medium)
        this.Field(SUBAGENT_SETTINGS, 'maxDepth', '最大递归深度')
        this.Field(SUBAGENT_SETTINGS, 'maxActiveSubagents', '子智能体并行数量上限')
      }
      if (this.document(SUBAGENT_MODEL_SETTINGS) !== undefined) { this.SubagentModels() }
      if (this.feedbackScope === SUBAGENT_SETTINGS && this.problem && !this.subagentConflicted()) {
        Text(this.problem).fontSize(13).fontColor($r('sys.color.font_secondary')).key('pluginSettingsStatus-subagent')
      }
      Row({ space: 8 }) {
        Blank()
        if (this.hasDraft(SUBAGENT_SCOPE)) {
          Button('放弃修改', { buttonStyle: ButtonStyleMode.TEXTUAL }).enabled(!this.saving)
            .key('pluginSettingsDiscard-subagent').onClick((): void => { this.discardSubagent(); })
        }
        Button(this.saving ? '保存中…' : '保存').key('pluginSettingsSave-subagent')
          .enabled(this.canEdit() && this.hasDraft(SUBAGENT_SCOPE) && !this.subagentConflicted() &&
            (!this.subagentAuthorization().enabled || this.subagentAuthorization().routes.length > 0))
          .onClick((): void => { this.save(SUBAGENT_SCOPE); })
      }.width('100%')
    }.width('100%').padding(16).borderRadius(12).alignItems(HorizontalAlign.Start)
      .backgroundColor($r('app.color.workspace_panel'))
  }

  private retainOnArchive(): boolean {
    const edit = this.foundEdit(WORKTREE_SETTINGS, 'retainOnArchive');
    return edit === undefined ? getBoolean(this.document(WORKTREE_SETTINGS)?.value, 'retainOnArchive') === true :
      edit.value === true;
  }

  private changeRetainOnArchive(enabled: boolean): void {
    if (!this.canEdit() || enabled === this.retainOnArchive()) { return; }
    this.edits = enabled === (getBoolean(this.document(WORKTREE_SETTINGS)?.value, 'retainOnArchive') === true) ? [] :
      [{ namespace: WORKTREE_SETTINGS, field: 'retainOnArchive', value: enabled }];
    this.problem = '';
  }

  @Builder
  private WorktreeCard() {
    Column({ space: 10 }) {
      Row({ space: 10 }) {
        Text($r('app.string.desktop_worktree_retain_on_archive')).fontSize(15).layoutWeight(1)
        Toggle({ type: ToggleType.Switch, isOn: this.retainOnArchive() }).key('pluginSetting-retainOnArchive')
          .enabled(this.canEdit()).accessibilityText($r('app.string.desktop_worktree_retain_on_archive'))
          .onChange((enabled: boolean): void => { this.changeRetainOnArchive(enabled); })
      }.width('100%')
      Text($r('app.string.desktop_worktree_retain_description')).fontSize(13).fontColor($r('sys.color.font_secondary'))
      Row({ space: 8 }) {
        Blank()
        if (this.hasDraft([WORKTREE_SETTINGS])) {
          Button($r('app.string.desktop_timeline_discard'), { buttonStyle: ButtonStyleMode.TEXTUAL }).enabled(!this.saving)
            .key('pluginSettingsDiscard-worktree').onClick((): void => { this.edits = []; this.problem = ''; })
        }
        Button(this.saving ? $r('app.string.desktop_timeline_saving') : $r('app.string.desktop_timeline_save'))
          .key('pluginSettingsSave-worktree').enabled(this.canEdit() && this.hasDraft([WORKTREE_SETTINGS]))
          .onClick((): void => { this.save([WORKTREE_SETTINGS]); })
      }.width('100%')
    }.width('100%').padding(16).borderRadius(12).backgroundColor($r('app.color.workspace_panel'))
      .alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        if (!this.scope) { Text('插件配置').fontSize(18).fontWeight(FontWeight.Medium).layoutWeight(1) }
        else { Blank() }
        if (this.reading) { LoadingProgress().width(20).height(20) }
        Button('刷新配置', { buttonStyle: ButtonStyleMode.TEXTUAL }).enabled(!this.reading && !this.saving)
          .onClick((): void => { this.load(); })
      }.width('100%')
      if ((this.problem && this.feedbackScope !== SUBAGENT_SETTINGS) ||
        (!this.configuration.writable && this.configuration.documents.length > 0)) {
        Text(this.problem || '本部署的设置为只读。').fontSize(13).fontColor($r('sys.color.font_secondary'))
          .key('pluginSettingsStatus').width('100%')
      }
      if (this.document(WORKTREE_SETTINGS) !== undefined) { this.WorktreeCard() }
      if (this.document(WEB_SETTINGS) !== undefined) { this.WebCard() }
      if (this.document(AGENT_LOOP_SETTINGS) !== undefined) {
        Column({ space: 12 }) {
          Text('Agent 循环').fontSize(17).fontWeight(FontWeight.Medium).width('100%')
          this.Field(AGENT_LOOP_SETTINGS, 'maxParallelToolCalls', '并行工具调用上限')
          this.Save([AGENT_LOOP_SETTINGS], 'pluginSettingsSave-agent-loop')
        }.width('100%').padding(16).borderRadius(12).backgroundColor($r('app.color.workspace_panel'))
      }
      if (this.document(PWSH_SETTINGS) !== undefined) { this.ShellCard(PWSH_SETTINGS) }
      else if (this.document(BASH_SETTINGS) !== undefined) { this.ShellCard(BASH_SETTINGS) }
      if (this.document(SUBAGENT_SETTINGS) !== undefined || this.document(SUBAGENT_MODEL_SETTINGS) !== undefined) {
        this.SubagentCard()
      }
      if (!this.reading && !this.problem && this.configuration.documents.length === 0) {
        Text('宿主未提供这些插件的配置。').fontSize(13).width('100%')
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }
}
