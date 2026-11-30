import { LengthMetrics } from '@kit.ArkUI';
import { preferences } from '@kit.ArkData';
import { StartupFrameCallback } from '../common/DesktopStartup';
import { DesktopPluginInstall } from './DesktopPluginInstall';
import { DesktopPluginCompatibilityNotice } from './DesktopPluginCompatibility';
import { desktopMenuOptions } from './DesktopMenuOptions';

const REGISTRY_PREFERENCES: string = 'dsh_desktop_plugin_install';
const LAST_REGISTRY: string = 'lastRegistry';

@Component
export struct DesktopPluginInstallDialog {
  @ObjectLink installer: DesktopPluginInstall;
  onClose: () => void = (): void => {};
  onHide: () => void = (): void => {};
  onEnable: () => void = (): void => {};
  @State private detailsOpen: boolean = false;
  @State private registryMenuOpen: boolean = false;
  private openRegistryAfterEdit: boolean = false;
  private registryAnchorEpoch: number = 0;

  aboutToAppear(): void {
    const context = this.getUIContext().getHostContext();
    let store: preferences.Preferences | undefined;
    let saved = '';
    try {
      if (context !== undefined) {
        store = preferences.getPreferencesSync(context, { name: REGISTRY_PREFERENCES });
        const previous = store.getSync(LAST_REGISTRY, '');
        if (typeof previous === 'string') { saved = previous; }
      }
    } catch (_) {}
    this.installer.openRegistryChoices(saved, (value: string): void => {
      try {
        store?.putSync(LAST_REGISTRY, value);
        store?.flush().catch((): void => {});
      } catch (_) {}
    });
  }

  private phaseTitle(): Resource {
    if (this.installer.bundled) { return $r('app.string.desktop_plugin_install_bundled_title'); }
    switch (this.installer.phase) {
      case 'starting': return $r('app.string.desktop_plugin_install_starting');
      case 'running': return $r('app.string.desktop_plugin_install_running');
      case 'applying': return $r('app.string.desktop_plugin_install_applying');
      case 'cancelling': return $r('app.string.desktop_plugin_install_cancelling');
      case 'unconfirmed':
      case 'unknown': return $r('app.string.desktop_plugin_install_unknown');
      case 'failed': return $r('app.string.desktop_plugin_install_failed');
      case 'cancelled': return $r('app.string.desktop_plugin_install_cancelled');
      default: return $r('app.string.desktop_plugin_install_done');
    }
  }

  private bundleMessage(): Resource {
    switch (this.installer.bundleNotice) {
      case 'shipped': return $r('app.string.desktop_plugin_install_bundled_locked');
      case 'installed': return $r('app.string.desktop_plugin_install_installed_locked');
      case 'refresh-failed': return $r('app.string.desktop_plugin_install_bundled_refresh_failed');
      default: return $r('app.string.desktop_plugin_install_bundled_changed');
    }
  }

  private registryActions(): MenuElement[] {
    const options: MenuElement[] = [];
    for (const registry of this.installer.registries) {
      options.push({ value: this.registryLabel(registry),
        icon: this.installer.registryIsSelected(registry) ? $r('app.media.dsh_dock_check') : undefined,
        action: (): void => { this.registryMenuOpen = false; this.installer.chooseRegistry(registry); } });
    }
    options.push({ value: $r('app.string.desktop_plugin_registry_custom'),
      icon: this.installer.registryCustom ? $r('app.media.dsh_dock_check') : undefined,
      action: (): void => { this.registryMenuOpen = false; this.installer.chooseCustomRegistry(); } });
    return options;
  }

  private registryMenuOptions(): MenuOptions {
    const options = desktopMenuOptions(Placement.BottomRight);
    options.onDisappear = (): void => { this.registryMenuOpen = false; };
    return options;
  }

  private registryAnchorAppeared(): void {
    if (!this.openRegistryAfterEdit) { return; }
    this.openRegistryAfterEdit = false;
    const epoch = ++this.registryAnchorEpoch;
    this.getUIContext().postFrameCallback(new StartupFrameCallback((): void => {
      if (this.registryAnchorEpoch === epoch && this.installer.phase === 'idle') { this.registryMenuOpen = true; }
    }));
  }

  private registryLabel(registry: string | null): ResourceStr {
    const host = this.installer.registryHost(registry);
    if (!host) { return $r('app.string.desktop_plugin_registry_default'); }
    if (host === 'registry.npmjs.org') { return $r('app.string.desktop_plugin_registry_official'); }
    if (host === 'registry.npmmirror.com') { return $r('app.string.desktop_plugin_registry_mirror'); }
    return host;
  }

  @Builder
  private Input() {
    Text(this.installer.mirrorRecovery ? $r('app.string.desktop_plugin_install_github_package_label') :
      $r('app.string.desktop_plugin_install_spec')).fontSize(13)
      .fontColor($r('sys.color.font_secondary'))
    TextInput({ text: this.installer.spec, placeholder: $r('app.string.desktop_plugin_install_placeholder') })
      .key('desktopPluginInstallSpec').width('100%').enabled(this.installer.phase !== 'checking')
      .defaultFocus(this.installer.mirrorRecovery)
      .onChange((value: string): void => { this.installer.spec = value; })
      .onSubmit((): void => { this.installer.inspect(); })
    Row({ space: 8 }) {
      TextInput({ text: this.installer.registry, placeholder: this.installer.registryCustom ?
        $r('app.string.desktop_plugin_registry_placeholder') : $r('app.string.desktop_plugin_registry_default') })
        .key('desktopPluginInstallRegistry').layoutWeight(1).enabled(this.installer.phase !== 'checking')
        .onChange((value: string): void => {
          if (value !== this.installer.registry) { this.installer.setRegistry(value); }
        })
      Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
        Row({ space: 5 }) {
          Text(this.installer.registryCustom ? $r('app.string.desktop_plugin_registry_custom') :
            this.registryLabel(this.installer.selectedRegistry())).fontSize(12).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1).key('desktopPluginInstallSelectedRegistry')
          Image($r('app.media.dsh_queue_chevron_down_outline')).width(16).height(16).supportSvg2(true)
            .draggable(false).accessibilityLevel('no')
        }
      }.height(36).constraintSize({ maxWidth: '46%' }).padding({ left: 8, right: 8 }).borderRadius(8)
      .key('desktopPluginInstallRegistryOptions')
      .accessibilityText($r('app.string.desktop_plugin_registry_label')).enabled(this.installer.phase !== 'checking')
      .onClick((): void => { this.registryMenuOpen = !this.registryMenuOpen; })
      .onAppear((): void => { this.registryAnchorAppeared(); })
      .onDisAppear((): void => { this.registryAnchorEpoch++; this.registryMenuOpen = false; })
      .bindMenu(this.registryMenuOpen, this.registryActions(), this.registryMenuOptions())
    }.width('100%')
    if (this.installer.registryInvalid) {
      Text($r('app.string.desktop_plugin_registry_invalid')).key('desktopPluginInstallInvalidRegistry')
        .fontSize(12).fontColor($r('app.color.workspace_status_error')).width('100%')
    }
    if (this.installer.mirrorGuide) { this.MirrorPackageGuide() }
  }

  @Builder
  private MirrorPackageGuide() {
    Column({ space: 7 }) {
      Text($r('app.string.desktop_plugin_install_github_guide_title')).fontSize(13).fontWeight(FontWeight.Medium)
      Text($r('app.string.desktop_plugin_install_github_guide_hint')).fontSize(12).lineHeight(18)
        .fontColor($r('sys.color.font_secondary'))
      Row({ space: 6 }) {
        Text($r('app.string.desktop_plugin_install_github_example_label')).fontSize(12)
        Text($r('app.string.desktop_plugin_install_github_example')).fontFamily('monospace').fontSize(12).layoutWeight(1)
        Button($r('app.string.desktop_plugin_install_github_fill'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .height(28).fontSize(12).key('desktopPluginInstallGithubFillExample').enabled(this.installer.phase === 'idle')
          .onClick((): void => {
            const example = this.getUIContext().getHostContext()?.resourceManager
              .getStringSync($r('app.string.desktop_plugin_install_github_example'));
            if (example !== undefined) { this.installer.spec = example; }
          })
      }.width('100%')
    }.key('desktopPluginInstallGithubGuide').width('100%').alignItems(HorizontalAlign.Start)
      .padding(10).borderRadius(8).backgroundColor($r('app.color.workspace_selection'))
  }

  @Builder
  private GithubRecovery() {
    Column({ space: 14 }) {
      Text($r('app.string.desktop_plugin_install_github_description')).fontSize(14).lineHeight(22).width('100%')
      Row({ space: 8 }) {
        Blank().layoutWeight(1)
        Button($r('app.string.desktop_plugin_install_github_cancel'),
          { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopPluginInstallGithubCancel').height(36).borderRadius(8)
          .border({ width: 0.5, color: $r('app.color.workspace_border') }).onClick(this.onClose)
        Button(this.installer.asksGithubMirror() ? $r('app.string.desktop_plugin_install_github_another_way') :
          $r('app.string.desktop_plugin_install_github_mirror'),
          { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED })
          .key('desktopPluginInstallUseMirror').height(36).borderRadius(8).defaultFocus(true)
          .onClick((): void => {
            this.detailsOpen = false;
            this.installer.recoverGithub();
          })
      }.width('100%')
    }.key('desktopPluginInstallGithubRecovery').width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private Identity() {
    Column({ space: 6 }) {
      Text(this.installer.name || this.installer.spec).fontSize(17).fontWeight(FontWeight.Medium)
        .key('desktopPluginInstallName').copyOption(CopyOptions.InApp)
      if (this.installer.version) {
        Text(this.installer.version).key('desktopPluginInstallVersion').fontSize(13).fontColor($r('sys.color.font_secondary'))
      }
      if (this.installer.description && this.installer.phase === 'review') {
        Text(this.installer.description).fontSize(14).maxLines(5).textOverflow({ overflow: TextOverflow.Ellipsis })
          .copyOption(CopyOptions.InApp)
      }
      if (this.installer.source) {
        Text(this.installer.source).key('desktopPluginInstallSource').fontSize(12)
          .fontColor($r('sys.color.font_secondary')).copyOption(CopyOptions.InApp)
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(9)
    .backgroundColor($r('app.color.workspace_selection'))
  }

  private restartReason(): Resource | undefined {
    switch (this.installer.receipt?.restartReason) {
      case 'no-hmr': return $r('app.string.desktop_plugin_install_receipt_no_hmr');
      case 'package-moved': return $r('app.string.desktop_plugin_install_receipt_package_moved');
      case 'host-module': return $r('app.string.desktop_plugin_install_receipt_host_module');
      case 'unmanaged-plugin': return $r('app.string.desktop_plugin_install_receipt_unmanaged');
      case 'module-comparison': return $r('app.string.desktop_plugin_install_receipt_comparison');
      default: return undefined;
    }
  }

  private restartReceipt(): ResourceStr {
    const resources = this.getUIContext().getHostContext()?.resourceManager;
    if (resources === undefined) { return $r('app.string.desktop_plugin_install_receipt_restart', ''); }
    const reason = this.restartReason();
    return resources.getStringSync($r('app.string.desktop_plugin_install_receipt_restart'),
      reason === undefined ? '' : resources.getStringSync(reason)).trimEnd();
  }

  @Builder
  private Status() {
    Row({ space: 8 }) {
      if (this.installer.busy() && this.installer.phase !== 'unconfirmed') { LoadingProgress().width(16).height(16) }
      Text(this.phaseTitle()).key('desktopPluginInstallPhase').fontSize(15).fontWeight(FontWeight.Medium)
    }
    if (this.installer.bundled) {
      Text($r('app.string.desktop_plugin_install_bundled_description')).key('desktopPluginInstallBundled')
        .fontSize(13).fontColor($r('sys.color.font_secondary')).width('100%')
    }
    if (this.installer.tried) {
      Text(this.installer.tried).fontSize(13).fontColor($r('sys.color.font_secondary'))
    }
    if (this.installer.phase === 'done') {
      if (this.installer.receipt?.noDependency) {
        Text($r('app.string.desktop_plugin_install_receipt_no_dependency')).key('desktopPluginInstallNoDependency')
          .fontSize(13).fontColor($r('sys.color.font_secondary')).width('100%')
      }
      if (this.installer.restartRequired) {
        Text(this.installer.receipt === undefined ? $r('app.string.desktop_plugin_install_restart') : this.restartReceipt())
          .key('desktopPluginInstallRestartReceipt').fontSize(13).fontColor($r('sys.color.font_secondary')).width('100%')
      }
      if (this.installer.receipt?.versionNotice !== undefined) {
        Text($r('app.string.desktop_plugin_install_receipt_other_version', this.installer.receipt.versionNotice.installed,
          this.installer.receipt.versionNotice.inspected, this.installer.receipt.versionNotice.exact))
          .key('desktopPluginInstallOtherVersion').fontSize(13).fontColor($r('sys.color.font_secondary')).width('100%')
      }
    }
  }

  @Builder
  private BuildApproval() {
    Column({ space: 8 }) {
      Text($r('app.string.desktop_plugin_install_build_approval_title'))
        .width('100%').fontSize(13).fontWeight(FontWeight.Medium)
      Text($r('app.string.desktop_plugin_install_build_approval_description'))
        .width('100%').fontSize(12.5).lineHeight(18).fontColor($r('sys.color.font_secondary'))
      Scroll() {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(6), cross: LengthMetrics.vp(6) } }) {
          ForEach(this.installer.pendingBuilds, (name: string, index: number): void => {
            Text(name).key('desktopPluginInstallPendingBuild-' + index).fontFamily('monospace').fontSize(12)
              .padding({ left: 8, right: 8, top: 2, bottom: 2 }).borderRadius(8)
              .backgroundColor($r('app.color.workspace_panel')).constraintSize({ maxWidth: '100%' })
          }, (name: string, index: number): string => index + ':' + name)
        }.width('100%')
      }.width('100%').constraintSize({ maxHeight: 144 }).align(Alignment.TopStart).scrollBar(BarState.Auto)
      Text($r('app.string.desktop_plugin_install_build_approval_consequence'))
        .key('desktopPluginInstallBuildApprovalWarning').width('100%').fontSize(12.5).lineHeight(18)
        .fontColor($r('sys.color.font_secondary'))
      Text($r('app.string.desktop_plugin_install_build_approval_caution'))
        .width('100%').fontSize(12.5).lineHeight(18).fontWeight(FontWeight.Medium).fontColor($r('sys.color.font_secondary'))
      Button($r('app.string.desktop_plugin_install_build_approval_retry'),
        { type: ButtonType.Normal, buttonStyle: ButtonStyleMode.EMPHASIZED })
        .key('desktopPluginInstallApproveBuilds').width('100%').height(36).borderRadius(8)
        .enabled(this.installer.canApproveBuilds() && !this.installer.catalogChecking).onClick((): void => {
          this.detailsOpen = false;
          this.installer.approveBuildsAndRetry();
        })
    }.key('desktopPluginInstallBuildApproval').width('100%').alignItems(HorizontalAlign.Start)
      .padding({ left: 14, right: 14, top: 12, bottom: 12 }).borderRadius(16)
      .border({ width: 0.5, color: $r('sys.color.warning') })
      .backgroundColor($r('app.color.desktop_approval_warning_background'))
  }

  @Builder
  private Output() {
    if (this.installer.output || this.installer.logPath) {
      Button(this.detailsOpen ? $r('app.string.desktop_plugin_install_hide_logs') :
        $r('app.string.desktop_plugin_install_show_logs'), { buttonStyle: ButtonStyleMode.TEXTUAL })
        .key('desktopPluginInstallLogs').onClick((): void => { this.detailsOpen = !this.detailsOpen; })
      if (this.detailsOpen) {
        Scroll() {
          Column({ space: 6 }) {
            Text(this.installer.output).fontSize(12).fontFamily('monospace').key('desktopPluginInstallOutput')
              .copyOption(CopyOptions.InApp).width('100%')
            if (this.installer.logPath) {
              Text(this.installer.logPath).fontSize(12).fontColor($r('sys.color.font_secondary'))
                .copyOption(CopyOptions.InApp).width('100%')
            }
          }.width('100%').alignItems(HorizontalAlign.Start).padding(8)
        }.width('100%').constraintSize({ maxHeight: 230 }).align(Alignment.TopStart).borderRadius(8)
        .backgroundColor($r('app.color.workspace_canvas'))
      }
    }
  }

  @Builder
  private Buttons() {
    Row({ space: 8 }) {
      Blank()
      if (this.installer.phase === 'idle' || this.installer.phase === 'checking') {
        Button($r('app.string.desktop_plugin_install_close'), { buttonStyle: ButtonStyleMode.TEXTUAL }).onClick(this.onClose)
        Button($r('app.string.desktop_plugin_install_check')).key('desktopPluginInstallInspect')
          .enabled(this.installer.phase === 'idle' && this.installer.spec.trim().length > 0)
          .onClick((): void => { this.installer.inspect(); })
      } else if (this.installer.phase === 'review') {
        Button($r('app.string.desktop_plugin_install_back'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopPluginInstallBack').onClick((): void => { this.installer.edit(); })
        Button($r('app.string.desktop_plugin_install_confirm')).key('desktopPluginInstallConfirm')
          .enabled(!this.installer.catalogChecking)
          .onClick((): void => { this.installer.start(); })
      } else if (this.installer.busy()) {
        if (this.installer.phase === 'unconfirmed' || (this.installer.phase === 'applying' && this.installer.problem)) {
          Button($r('app.string.desktop_plugin_install_recover'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopPluginInstallRecover').onClick((): void => { this.installer.recover(); })
        }
        if (this.installer.phase !== 'applying') {
          Button($r('app.string.desktop_plugin_install_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopPluginInstallCancel').enabled(this.installer.canCancel())
            .onClick((): void => { this.installer.cancel(); })
        }
        Button($r('app.string.desktop_plugin_install_hide')).key('desktopPluginInstallHide').onClick(this.onHide)
      } else {
        if (this.installer.phase === 'done' || this.installer.phase === 'unknown') {
          Button($r('app.string.desktop_plugin_install_another'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopPluginInstallAnother').enabled(!this.installer.enabling)
            .onClick((): void => { this.detailsOpen = false; this.installer.reset(); })
        } else if (!this.installer.canApproveBuilds()) {
          if (this.installer.canChangeFailedRegistry()) {
            Button($r('app.string.desktop_plugin_registry_change'), { buttonStyle: ButtonStyleMode.TEXTUAL })
              .key('desktopPluginInstallChangeRegistry').onClick((): void => {
                this.openRegistryAfterEdit = true;
                if (this.installer.changeFailedRegistry()) { this.detailsOpen = false; }
                else { this.openRegistryAfterEdit = false; }
              })
          }
          Button($r('app.string.desktop_plugin_install_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopPluginInstallRetry').onClick((): void => { this.detailsOpen = false; this.installer.retry(); })
        }
        if (this.installer.offersEnable()) {
          Button(this.installer.bundled ? $r('app.string.desktop_plugin_install_bundled_enable') :
            $r('app.string.desktop_plugin_install_enable')).key('desktopPluginInstallEnable')
            .enabled(!this.installer.enabling).onClick(this.onEnable)
        } else {
          Button($r('app.string.desktop_plugin_install_close')).onClick(this.onClose)
        }
      }
    }.width('100%')
  }

  build() {
    Column({ space: 12 }) {
      Row() {
        if (this.installer.canRecoverGithub()) {
          Text(this.installer.githubTimedOut() ? $r('app.string.desktop_plugin_install_github_timeout_title') :
            $r('app.string.desktop_plugin_install_github_failed_title')).key('desktopPluginInstallGithubTitle')
            .fontSize(20).fontWeight(FontWeight.Medium)
        } else {
          Text($r('app.string.desktop_plugin_install_add')).fontSize(20).fontWeight(FontWeight.Medium)
        }
        Blank()
        Button({ type: ButtonType.Normal, buttonStyle: ButtonStyleMode.TEXTUAL }) {
          Image($r('app.media.dsh_dock_close')).width(14).height(14).supportSvg2(true)
            .draggable(false).accessibilityLevel('no')
        }.width(34).height(34).padding(0).borderRadius(8).key('desktopPluginInstallClose')
        .accessibilityText(this.installer.canCancel() ? $r('app.string.desktop_plugin_install_cancel') :
          $r('app.string.desktop_plugin_install_close')).onClick(this.onClose)
      }.width('100%')
      if (this.installer.canRecoverGithub()) {
        this.GithubRecovery()
      } else {
        if (this.installer.phase === 'idle' || this.installer.phase === 'checking') {
          this.Input()
        } else {
          this.Identity()
          if (this.installer.phase !== 'review') { this.Status() }
          if (this.installer.canApproveBuilds()) { this.BuildApproval() }
          if (this.installer.phase === 'done' && this.installer.approvedBuilds.length > 0) {
            Text($r('app.string.desktop_plugin_install_build_approval_receipt', this.installer.approvedBuilds.join(', ')))
              .key('desktopPluginInstallBuildApprovalReceipt').width('100%').fontSize(13)
              .fontColor($r('sys.color.font_secondary')).copyOption(CopyOptions.InApp)
          }
          this.Output()
        }
        if (this.installer.bundleNotice) {
          Text(this.bundleMessage()).key('desktopPluginInstallProblem').fontSize(13)
            .fontColor($r('app.color.workspace_status_error')).width('100%')
        } else if (this.installer.compatibility !== undefined) {
          DesktopPluginCompatibilityNotice({ problem: this.installer.compatibility })
        } else if (this.installer.catalogTargetChanged) {
          Text($r('app.string.desktop_plugin_install_catalog_stale')).key('desktopPluginInstallCatalogStale')
            .fontSize(13).fontColor($r('app.color.workspace_status_error')).width('100%')
        } else if (this.installer.problem) {
          Text(this.installer.problem === 'stale-approval' ?
            $r('app.string.desktop_plugin_install_build_approval_stale') : this.installer.problem)
            .key('desktopPluginInstallProblem').fontSize(13)
            .fontColor($r('app.color.workspace_status_error')).width('100%').copyOption(CopyOptions.InApp)
        }
        this.Buttons()
      }
    }.key('desktopPluginInstallDialog').padding(18).width('100%').alignItems(HorizontalAlign.Start)
  }
}
