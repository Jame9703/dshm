/**
 * 极简沉浸光感操作卡片：在回答下方展示 Host 登记的推荐操作。
 * 行为由父组件传入的 onAct 执行；非忽略操作先弹出原生确认，失败只提示失败，不弹成功提示。
 */
import { maskedDisplay } from './MobileSecretDisplay';
import type { SessionActionCard } from 'appstate';
import { actionButtonMaterial, immersiveMaterialSupported, tintedMaterial } from 'platform';
import {
  accentTint,
  isNativeDark,
  Light,
  neutralText,
  neutralTint,
  RADIUS_CARD,
  topControlLightColor
} from './MobileTheme';

const ACTION_CREATE: string = 'create_personalized_page';
const ACTION_PLUGIN: string = 'enable_official_plugin';
const SLOT_RIGHT: string = 'sidebar-right';
const SLOT_PAGE: string = 'page';
const SLOT_LEFT: string = 'sidebar-left';
const SLOT_CUSTOM: string = 'custom';
const BRIEF_FOLD: number = 96;
const CONTENT_FOLD: number = 180;
const PANEL_TINT_DARK: string = '#EB16171C';
const PANEL_TINT_LIGHT: string = '#F2FFFFFF';

interface CardFingerprint {
  cardId: string;
  turn: number;
  action: string;
  phase: string;
  title: string;
  brief: string;
  slot: string;
  initialContent: string;
  name: string;
  application: string;
  builds: string;
  customLocation: string;
}

@Component
export struct MobileActionCard {
  @Prop @Watch('onCardChanged') card: SessionActionCard = {
    cardId: '', turn: 0, action: '', title: '', brief: '', slot: '', initialContent: '',
    name: '', phase: '', application: '', pendingBuilds: [], customLocation: ''
  };
  @Prop writable: boolean = false;
  @State private catalog: string = '';
  onCheck: (card: SessionActionCard) => Promise<string> = (_card: SessionActionCard): Promise<string> =>
    Promise.resolve('');
  onAct: (card: SessionActionCard, verb: string, slot: string, customLocation: string) => Promise<boolean> =
    (_card: SessionActionCard, _verb: string, _slot: string, _customLocation: string): Promise<boolean> =>
      Promise.resolve(false);

  @State private expanded: boolean = false;
  @State private contentExpanded: boolean = false;
  @State private selected: string = '';
  @State private custom: string = '';
  @State private busy: boolean = false;
  @State private failure: string = '';
  private mounted: boolean = false;
  private identity: string = '';
  private actionSeq: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    this.expanded = false;
    this.contentExpanded = false;
    this.selected = '';
    this.custom = this.card.customLocation ?? '';
    this.busy = false;
    this.failure = '';
    this.identity = this.card.cardId + ':' + String(this.card.turn);
    this.checkCatalog();
  }

  private checkCatalog(): void {
    this.catalog = '';
    if (!this.isPlugin() || !this.pluginOffered() || !this.pluginReady()) { return; }
    const key = this.identity;
    this.catalog = 'loading';
    this.onCheck(this.card).then((result: string): void => {
      if (this.mounted && key === this.identity) { this.catalog = result; }
    }).catch((): void => {
      if (this.mounted && key === this.identity) { this.catalog = ''; }
    });
  }

  aboutToDisappear(): void {
    this.mounted = false;
  }

  private onCardChanged(): void {
    if (!this.mounted) { return; }
    const identity: string = this.card.cardId + ':' + String(this.card.turn);
    if (identity === this.identity) {
      if (this.selected.length === 0 && this.custom.length === 0 && this.card.customLocation.trim().length > 0) {
        this.custom = this.card.customLocation;
      }
      return;
    }
    this.identity = identity;
    this.checkCatalog();
    this.actionSeq++;
    this.expanded = false;
    this.contentExpanded = false;
    this.selected = '';
    this.custom = this.card.customLocation ?? '';
    this.busy = false;
    this.failure = '';
  }

  private isCreate(): boolean {
    return this.card.action === ACTION_CREATE;
  }

  private isPlugin(): boolean {
    return this.card.action === ACTION_PLUGIN;
  }

  private knownSlot(slot: string): boolean {
    return slot === SLOT_RIGHT || slot === SLOT_PAGE || slot === SLOT_LEFT;
  }

  private baseSlot(): string {
    return this.knownSlot(this.card.slot) ? this.card.slot : SLOT_PAGE;
  }

  private effectiveLocation(): string {
    if (this.selected.length > 0) { return this.selected; }
    if (this.card.customLocation.trim().length > 0) { return SLOT_CUSTOM; }
    return this.knownSlot(this.card.slot) ? this.card.slot : '';
  }

  private locationValid(): boolean {
    const location: string = this.effectiveLocation();
    if (location === SLOT_CUSTOM) {
      const text: string = this.custom.trim();
      return text.length > 0 && text.length <= 1000;
    }
    return this.knownSlot(location);
  }

  private slotLabel(slot: string): Resource {
    switch (slot) {
      case SLOT_RIGHT: return $r('app.string.mobile_action_card_slot_sidebar_right');
      case SLOT_PAGE: return $r('app.string.mobile_action_card_slot_page');
      case SLOT_LEFT: return $r('app.string.mobile_action_card_slot_sidebar_left');
      default: return $r('app.string.mobile_action_card_slot_custom');
    }
  }

  private locationValue(): ResourceStr {
    const location: string = this.effectiveLocation();
    if (location === SLOT_CUSTOM) { return this.custom.trim(); }
    if (this.knownSlot(location)) { return this.slotLabel(location); }
    return this.slotLabel(this.baseSlot());
  }

  private slotOptions(): string[] {
    return [SLOT_RIGHT, SLOT_PAGE, SLOT_LEFT, SLOT_CUSTOM];
  }

  private createOffered(): boolean {
    const phase: string = this.card.phase;
    return phase === '' || phase === 'cancelled' || phase === 'failed' ||
      phase === 'interrupted' || phase === 'unconfirmed';
  }

  private pluginReady(): boolean {
    return this.card.name.trim().length > 0;
  }

  private pluginOffered(): boolean {
    const phase: string = this.card.phase;
    return phase === '' || phase === 'failed' || phase === 'unconfirmed';
  }

  private pluginEnableAllowed(): boolean {
    return (this.catalog === 'available' || this.catalog === 'installable') &&
      this.pluginOffered() && this.pluginReady() && this.card.pendingBuilds.length === 0;
  }

  private pluginNoticeVisible(): boolean {
    return this.pluginOffered() && this.pluginReady() && this.card.pendingBuilds.length === 0;
  }

  private creationCreating(): boolean {
    return this.card.phase === 'creating';
  }

  private creationInstalled(): boolean {
    return this.card.phase === 'installed' || this.card.phase === 'kept';
  }

  private creationRemoved(): boolean {
    return this.card.phase === 'removed';
  }

  private dismissAllowed(): boolean {
    if (this.card.phase === 'dismissed') { return false; }
    if (this.isCreate()) { return this.createOffered(); }
    if (this.isPlugin()) { return this.pluginOffered(); }
    return this.card.cardId.length > 0;
  }

  private hasControl(): boolean {
    if (this.dismissAllowed()) { return true; }
    if (this.isCreate()) {
      return this.createOffered() || this.creationCreating() || this.creationInstalled() || this.creationRemoved();
    }
    return this.isPlugin() && this.pluginEnableAllowed();
  }

  private verbEnabled(verb: string): boolean {
    if (!this.writable || this.busy) { return false; }
    if (verb === 'dismiss') { return this.dismissAllowed(); }
    if (this.isCreate()) {
      if (verb === 'create') { return this.createOffered() && this.locationValid(); }
      if (verb === 'cancel') { return this.creationCreating(); }
      if (verb === 'undo') { return this.creationInstalled(); }
      if (verb === 'restore') { return this.creationRemoved(); }
      return false;
    }
    if (this.isPlugin()) { return verb === 'enable' && this.pluginEnableAllowed(); }
    return false;
  }

  private actionSlot(verb: string): string {
    if (this.isCreate() && (verb === 'create' || verb === 'dismiss')) {
      const location: string = this.effectiveLocation();
      return location === SLOT_CUSTOM ? this.baseSlot() : (this.knownSlot(location) ? location : this.baseSlot());
    }
    return '';
  }

  private actionLocation(verb: string): string {
    if (this.isCreate() && (verb === 'create' || verb === 'dismiss') &&
      this.effectiveLocation() === SLOT_CUSTOM) {
      return this.custom.trim();
    }
    return '';
  }

  private fingerprint(): CardFingerprint {
    return {
      cardId: this.card.cardId,
      turn: this.card.turn,
      action: this.card.action,
      phase: this.card.phase,
      title: this.card.title,
      brief: this.card.brief,
      slot: this.card.slot,
      initialContent: this.card.initialContent,
      name: this.card.name,
      application: this.card.application,
      builds: this.card.pendingBuilds.join('\u0000'),
      customLocation: this.card.customLocation
    };
  }

  private sameFingerprint(fp: CardFingerprint): boolean {
    return this.card.cardId === fp.cardId && this.card.turn === fp.turn && this.card.action === fp.action &&
      this.card.phase === fp.phase && this.card.title === fp.title && this.card.brief === fp.brief &&
      this.card.slot === fp.slot && this.card.initialContent === fp.initialContent &&
      this.card.name === fp.name && this.card.application === fp.application &&
      this.card.pendingBuilds.join('\u0000') === fp.builds && this.card.customLocation === fp.customLocation;
  }

  private notify(message: Resource): void {
    if (!this.mounted) { return; }
    this.getUIContext().getPromptAction().showToast({ message: message });
  }

  private request(verb: string): void {
    if (!this.verbEnabled(verb)) { return; }
    if (verb === 'dismiss') {
      this.execute(verb, this.actionSlot(verb), this.actionLocation(verb));
      return;
    }
    const fp: CardFingerprint = this.fingerprint();
    this.getUIContext().showAlertDialog({
      title: this.confirmTitle(verb),
      message: this.confirmMessage(verb),
      primaryButton: { value: $r('app.string.mobile_action_card_dialog_cancel'), action: (): void => {} },
      secondaryButton: {
        value: this.confirmAction(verb),
        action: (): void => {
          if (!this.mounted) { return; }
          if (!this.sameFingerprint(fp)) {
            this.failure = 'expired';
            this.notify($r('app.string.mobile_action_card_expired'));
            return;
          }
          if (!this.verbEnabled(verb)) { return; }
          this.execute(verb, this.actionSlot(verb), this.actionLocation(verb));
        }
      }
    });
  }

  private async execute(verb: string, slot: string, location: string): Promise<void> {
    const fp: CardFingerprint = this.fingerprint();
    const token: number = ++this.actionSeq;
    this.busy = true;
    this.failure = '';
    let ok: boolean = false;
    try {
      ok = await this.onAct(this.card, verb, slot, location);
    } catch (err) {
      ok = false;
    }
    if (!this.mounted || token !== this.actionSeq) { return; }
    this.busy = false;
    if (ok) { return; }
    if (!this.sameFingerprint(fp)) {
      this.failure = 'expired';
      this.notify($r('app.string.mobile_action_card_expired'));
    } else {
      this.failure = 'failed';
      this.notify($r('app.string.mobile_action_card_failure'));
    }
  }

  private confirmTitle(verb: string): Resource {
    switch (verb) {
      case 'create': return $r('app.string.mobile_action_card_confirm_create_title');
      case 'cancel': return $r('app.string.mobile_action_card_confirm_cancel_title');
      case 'undo': return $r('app.string.mobile_action_card_confirm_undo_title');
      case 'restore': return $r('app.string.mobile_action_card_confirm_restore_title');
      case 'enable': return $r('app.string.mobile_action_card_confirm_enable_title');
      default: return $r('app.string.mobile_action_card_confirm_create_title');
    }
  }

  private confirmMessage(verb: string): Resource {
    switch (verb) {
      case 'create': return $r('app.string.mobile_action_card_confirm_create_message');
      case 'cancel': return $r('app.string.mobile_action_card_confirm_cancel_message');
      case 'undo': return $r('app.string.mobile_action_card_confirm_undo_message');
      case 'restore': return $r('app.string.mobile_action_card_confirm_restore_message');
      case 'enable': return $r('app.string.mobile_action_card_confirm_enable_message', this.card.name.trim());
      default: return $r('app.string.mobile_action_card_confirm_create_message');
    }
  }

  private confirmAction(verb: string): Resource {
    switch (verb) {
      case 'create': return $r('app.string.mobile_action_card_confirm_create_action');
      case 'cancel': return $r('app.string.mobile_action_card_confirm_cancel_action');
      case 'undo': return $r('app.string.mobile_action_card_confirm_undo_action');
      case 'restore': return $r('app.string.mobile_action_card_confirm_restore_action');
      case 'enable': return $r('app.string.mobile_action_card_confirm_enable_action');
      default: return $r('app.string.mobile_action_card_confirm_create_action');
    }
  }

  private hasStatus(): boolean {
    if (this.isCreate()) { return this.card.phase.length > 0; }
    if (this.isPlugin()) { return this.card.phase.length > 0 || !this.pluginReady(); }
    return true;
  }

  private statusLabel(): ResourceStr {
    if (this.isCreate()) { return this.creationStatus(); }
    if (this.isPlugin()) { return this.pluginStatus(); }
    if (this.card.phase === 'dismissed') { return $r('app.string.mobile_action_card_dismissed'); }
    return $r('app.string.mobile_action_card_unknown_action');
  }

  private creationStatus(): ResourceStr {
    switch (this.card.phase) {
      case '': return '';
      case 'dismissed': return $r('app.string.mobile_action_card_dismissed');
      case 'creating': return $r('app.string.mobile_action_card_creating');
      case 'installing': return $r('app.string.mobile_action_card_installing');
      case 'cancelled': return $r('app.string.mobile_action_card_cancelled');
      case 'installed': return $r('app.string.mobile_action_card_installed');
      case 'kept': return $r('app.string.mobile_action_card_kept');
      case 'removed': return $r('app.string.mobile_action_card_removed');
      case 'failed': return $r('app.string.mobile_action_card_create_failed');
      case 'interrupted': return $r('app.string.mobile_action_card_create_interrupted');
      case 'unconfirmed': return $r('app.string.mobile_action_card_unconfirmed_page');
      default: return $r('app.string.mobile_action_card_status_updated');
    }
  }

  private pluginStatus(): ResourceStr {
    const phase: string = this.card.phase;
    if (phase === '') {
      return this.pluginReady() ? '' : $r('app.string.mobile_action_card_plugin_missing');
    }
    switch (phase) {
      case 'dismissed': return $r('app.string.mobile_action_card_dismissed');
      case 'enabled': return this.card.application === 'restart-required'
        ? $r('app.string.mobile_action_card_plugin_restart') : $r('app.string.mobile_action_card_plugin_enabled');
      case 'already-enabled': return $r('app.string.mobile_action_card_plugin_already_enabled');
      case 'failed': return this.card.pendingBuilds.length > 0
        ? $r('app.string.mobile_action_card_plugin_builds_blocked')
        : $r('app.string.mobile_action_card_plugin_failed');
      case 'unconfirmed': return $r('app.string.mobile_action_card_plugin_unconfirmed');
      default: return $r('app.string.mobile_action_card_status_updated');
    }
  }

  private hasApplication(): boolean {
    if (!this.isCreate() || this.card.phase === 'failed') { return false; }
    const application: string = this.card.application;
    return application === 'restart-required' || application === 'overridden' ||
      application === 'failed' || application === 'cancelled';
  }

  private applicationLabel(): Resource {
    switch (this.card.application) {
      case 'restart-required': return $r('app.string.mobile_action_card_application_restart');
      case 'overridden': return $r('app.string.mobile_action_card_application_overridden');
      case 'failed': return $r('app.string.mobile_action_card_application_failed');
      case 'cancelled': return $r('app.string.mobile_action_card_application_cancelled');
      default: return $r('app.string.mobile_action_card_status_updated');
    }
  }

  private statusColor(): string {
    if (this.isCreate()) {
      const phase: string = this.card.phase;
      if (phase === 'installed' || phase === 'kept') { return Light.SUCCESS; }
      if (phase === 'failed' || phase === 'interrupted' || phase === 'unconfirmed') { return Light.WARNING; }
      if (phase === 'creating' || phase === 'installing') { return Light.ACCENT; }
      return Light.TEXT_SECONDARY;
    }
    if (this.isPlugin()) {
      const phase: string = this.card.phase;
      if (phase === 'enabled' || phase === 'already-enabled') { return Light.SUCCESS; }
      if (phase === 'failed' || phase === 'unconfirmed' || !this.pluginReady()) { return Light.WARNING; }
      return Light.TEXT_SECONDARY;
    }
    return this.card.phase === 'dismissed' ? Light.TEXT_SECONDARY : Light.WARNING;
  }

  private failureLabel(): Resource {
    return this.failure === 'expired'
      ? $r('app.string.mobile_action_card_expired')
      : $r('app.string.mobile_action_card_failure');
  }

  private briefFoldable(): boolean {
    return this.card.brief.replace(/\s+/g, ' ').trim().length > BRIEF_FOLD;
  }

  private briefText(): string {
    if (this.expanded || !this.briefFoldable()) { return this.card.brief; }
    const compact: string = this.card.brief.replace(/\s+/g, ' ').trim();
    return compact.substring(0, BRIEF_FOLD).trimEnd() + '…';
  }

  private contentFoldable(): boolean {
    return this.card.initialContent.replace(/\s+/g, ' ').trim().length > CONTENT_FOLD;
  }

  private contentText(): string {
    if (this.contentExpanded || !this.contentFoldable()) { return this.card.initialContent; }
    const compact: string = this.card.initialContent.replace(/\s+/g, ' ').trim();
    return compact.substring(0, CONTENT_FOLD).trimEnd() + '…';
  }

  private titleText(): ResourceStr {
    return this.card.title.trim().length > 0
      ? maskedDisplay(this.card.title)
      : $r('app.string.mobile_action_card_untitled');
  }

  private pluginNameText(): ResourceStr {
    return this.pluginReady() ? this.card.name.trim() : $r('app.string.mobile_action_card_package_unknown');
  }

  private panelTint(): string {
    return isNativeDark() ? PANEL_TINT_DARK : PANEL_TINT_LIGHT;
  }

  @Builder
  Summary() {
    Text(this.titleText())
      .width('100%')
      .fontSize(15)
      .lineHeight(21)
      .fontWeight(FontWeight.Medium)
      .fontColor(Light.TEXT)
      .maxLines(3)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
    if (this.card.brief.trim().length > 0) {
      Column({ space: 2 }) {
        Text(maskedDisplay(this.briefText()))
          .width('100%')
          .fontSize(13)
          .lineHeight(19)
          .fontColor(Light.TEXT_SECONDARY)
          .wordBreak(WordBreak.BREAK_WORD)
        if (this.briefFoldable()) {
          Text(this.expanded ? $r('app.string.mobile_action_card_collapse')
            : $r('app.string.mobile_action_card_expand'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.ACCENT)
            .padding({ top: 6, bottom: 2 })
            .onClick((): void => { this.expanded = !this.expanded; })
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  InitialContent() {
    if (this.card.initialContent.trim().length > 0) {
      Column({ space: 3 }) {
        Row({ space: 6 }) {
          Text($r('app.string.mobile_action_card_initial_content'))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
          if (this.contentFoldable()) {
            Text(this.contentExpanded ? $r('app.string.mobile_action_card_collapse_content')
              : $r('app.string.mobile_action_card_expand_content'))
              .fontSize(12)
              .fontColor(Light.ACCENT)
              .onClick((): void => { this.contentExpanded = !this.contentExpanded; })
          }
        }
        .width('100%')
        Text(maskedDisplay(this.contentText()))
          .width('100%')
          .fontSize(13)
          .lineHeight(19)
          .fontColor(Light.TEXT_SECONDARY)
          .wordBreak(WordBreak.BREAK_WORD)
      }
      .width('100%')
      .padding({ left: 10, right: 10, top: 8, bottom: 8 })
      .borderRadius(12)
      .backgroundColor(Light.TILE_BG)
      .border({ width: 0.5, color: Light.TILE_BORDER })
      .alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  SlotChip(id: string) {
    Text(this.slotLabel(id))
      .fontSize(13)
      .fontWeight(this.effectiveLocation() === id ? FontWeight.Medium : FontWeight.Normal)
      .fontColor(this.effectiveLocation() === id ? Light.ACCENT : Light.TEXT)
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })
      .borderRadius(12)
      .backgroundColor(this.effectiveLocation() === id ? Light.ACCENT_SOFT : Light.PRESS_BG)
      .border({ width: 0.5, color: this.effectiveLocation() === id ? Light.ACCENT : Light.TILE_BORDER })
      .stateStyles({ pressed: { .opacity(0.7) } })
      .enabled(this.writable && !this.busy)
      .accessibilitySelected(this.effectiveLocation() === id)
      .onClick((): void => {
        if (!this.writable || this.busy) { return; }
        this.selected = id;
        this.failure = '';
      })
  }

  @Builder
  LocationPicker() {
    Column({ space: 6 }) {
      Text($r('app.string.mobile_action_card_location'))
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
      Scroll() {
        Row({ space: 8 }) {
          ForEach(this.slotOptions(), (id: string) => {
            this.SlotChip(id)
          }, (id: string): string => id)
        }
      }
      .width('100%')
      .scrollable(ScrollDirection.Horizontal)
      .scrollBar(BarState.Off)
      .edgeEffect(EdgeEffect.None)
      if (this.effectiveLocation() === SLOT_CUSTOM) {
        Column({ space: 5 }) {
          Text($r('app.string.mobile_action_card_custom_label'))
            .width('100%')
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
          TextArea({ text: this.custom, placeholder: $r('app.string.mobile_action_card_custom_placeholder') })
            .width('100%')
            .constraintSize({ minHeight: 64, maxHeight: 120 })
            .fontSize(14)
            .fontColor(Light.TEXT)
            .placeholderColor(Light.TEXT_TERTIARY)
            .backgroundColor(Light.FIELD_BG)
            .borderRadius(12)
            .maxLength(1000)
            .enabled(this.writable && !this.busy)
            .onChange((value: string): void => {
              if (value !== this.custom) {
                this.custom = value;
                this.failure = '';
              }
            })
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  Placement() {
    if (this.isCreate() && !this.createOffered() && this.effectiveLocation().length > 0) {
      Row({ space: 6 }) {
        Text($r('app.string.mobile_action_card_location'))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
        Text(this.locationValue())
          .fontSize(12)
          .fontColor(Light.TEXT)
          .layoutWeight(1)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
    }
  }

  @Builder
  PluginInfo() {
    Row({ space: 8 }) {
      Text($r('app.string.mobile_action_card_package'))
        .fontSize(12)
        .fontColor(Light.TEXT_SECONDARY)
      Text(this.pluginNameText())
        .fontSize(12)
        .fontColor(Light.TEXT)
        .layoutWeight(1)
        .wordBreak(WordBreak.BREAK_ALL)
    }
    .width('100%')
    .padding({ left: 10, right: 10, top: 8, bottom: 8 })
    .borderRadius(12)
    .backgroundColor(Light.TILE_BG)
    .border({ width: 0.5, color: Light.TILE_BORDER })
    .alignItems(VerticalAlign.Center)
    if (this.pluginNoticeVisible()) {
      if (this.catalog === '' || this.catalog === 'enabled') {
        Text(this.catalog === 'enabled' ? $r('app.string.mobile_action_card_plugin_enabled') :
          $r('app.string.mobile_action_card_unavailable'))
        .width('100%')
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
      }
    }
  }

  @Builder
  PendingBuilds() {
    if (this.isPlugin() && this.card.phase === 'failed' && this.card.pendingBuilds.length > 0) {
      Column({ space: 4 }) {
        Text($r('app.string.mobile_action_card_builds_title'))
          .fontSize(12)
          .fontColor(Light.WARNING)
        ForEach(this.card.pendingBuilds, (pkg: string, index: number) => {
          Text(pkg)
            .width('100%')
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .wordBreak(WordBreak.BREAK_ALL)
        }, (pkg: string, index: number): string => String(index) + ':' + pkg)
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
    }
  }

  @Builder
  Status() {
    if (this.busy) {
      Row({ space: 6 }) {
        LoadingProgress().width(14).height(14).color(Light.ACCENT)
        Text($r('app.string.mobile_action_card_working'))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    if (this.hasStatus()) {
      Text(this.statusLabel())
        .width('100%')
        .fontSize(12)
        .lineHeight(18)
        .fontColor(this.statusColor())
    }
    if (this.hasApplication()) {
      Text(this.applicationLabel())
        .width('100%')
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.TEXT_SECONDARY)
    }
    if (this.failure.length > 0) {
      Text(this.failureLabel())
        .width('100%')
        .fontSize(12)
        .lineHeight(18)
        .fontColor(Light.DANGER)
    }
  }

  @Builder
  ActionButton(label: Resource, primary: boolean, disabled: boolean, action: () => void) {
    Button() {
      Text(label)
        .fontSize(14)
        .fontWeight(FontWeight.Medium)
        .fontColor(primary ? Color.White : neutralText())
    }
    .height(42)
    .layoutWeight(1)
    .padding(0)
    .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : (primary ? Light.ACCENT : Light.SURFACE_ALT))
    .systemMaterial(actionButtonMaterial(primary ? accentTint() : neutralTint()))
    .enabled(!disabled)
    .onClick(action)
  }

  @Builder
  Actions() {
    if (this.hasControl()) {
      Row({ space: 8 }) {
        if (this.dismissAllowed()) {
          this.ActionButton($r('app.string.mobile_action_card_dismiss'), false,
            !this.writable || this.busy, (): void => { this.request('dismiss'); })
        }
        if (this.isCreate()) {
          if (this.createOffered()) {
            this.ActionButton(this.card.phase === '' ? $r('app.string.mobile_action_card_create')
              : $r('app.string.mobile_action_card_create_retry'), true,
              !this.writable || this.busy || !this.locationValid(),
              (): void => { this.request('create'); })
          } else if (this.creationCreating()) {
            this.ActionButton($r('app.string.mobile_action_card_cancel'), false,
              !this.writable || this.busy, (): void => { this.request('cancel'); })
          } else if (this.creationInstalled()) {
            this.ActionButton($r('app.string.mobile_action_card_undo'), false,
              !this.writable || this.busy, (): void => { this.request('undo'); })
          } else if (this.creationRemoved()) {
            this.ActionButton($r('app.string.mobile_action_card_restore'), true,
              !this.writable || this.busy, (): void => { this.request('restore'); })
          }
        } else if (this.isPlugin() && this.pluginEnableAllowed()) {
          this.ActionButton(this.card.phase === '' ? $r('app.string.mobile_action_card_enable')
            : $r('app.string.mobile_action_card_retry_enable'), true,
            !this.writable || this.busy, (): void => { this.request('enable'); })
        }
      }
      .width('100%')
    }
  }

  @Builder
  Body() {
    this.Summary()
    if (this.card.phase === 'dismissed') {
      this.Status()
    } else if (this.isCreate()) {
      this.InitialContent()
      if (this.createOffered()) {
        this.LocationPicker()
      } else {
        this.Placement()
      }
      this.Status()
    } else if (this.isPlugin()) {
      this.PluginInfo()
      this.Status()
      this.PendingBuilds()
    } else {
      this.Status()
    }
    if (!this.writable && this.hasControl()) {
      Text($r('app.string.mobile_action_card_readonly'))
        .width('100%')
        .fontSize(12)
        .fontColor(Light.TEXT_TERTIARY)
    }
    this.Actions()
  }

  build() {
    Column({ space: 10 }) {
      this.Body()
    }
    .width('100%')
    .padding({ left: 14, right: 14, top: 12, bottom: 12 })
    .borderRadius(RADIUS_CARD)
    .alignItems(HorizontalAlign.Start)
    .backgroundColor(this.panelTint())
    .border({ width: immersiveMaterialSupported() ? 0 : 0.5, color: Light.CARD_BORDER })
    .shadow(immersiveMaterialSupported()
      ? { radius: 0, color: '#00000000', offsetX: 0, offsetY: 0 }
      : { radius: 16, color: Light.SHADOW_CARD, offsetX: 0, offsetY: 6 })
    .systemMaterial(tintedMaterial('thick', false, this.panelTint(), true, topControlLightColor(isNativeDark())))
  }
}
