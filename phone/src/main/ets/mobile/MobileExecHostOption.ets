import { SessionHub } from 'appstate';
import {
  EXEC_HOST_LOCAL,
  execHostFailure,
  parseExecHostListing,
  parseExecHostSelection,
  parseExecHostState
} from 'appstate';
import type {
  ExecHostDir,
  ExecHostEntry,
  ExecHostListing,
  ExecHostSelection,
  ExecHostState
} from 'appstate';
import { Connection } from 'connection';
import type { RpcResult } from 'connection';
import { buildArgs } from 'dshcompat';
import { Light, accentTint, neutralTint, neutralText } from './MobileTheme';
import { actionButtonMaterial, immersiveMaterialSupported } from 'platform';

/**
 * 会话级「工具执行主机」选项（对齐 WebUI exec-host）。
 * 宿主未注册任何远端执行主机（hosts 为空）或端点不可用时整体隐藏；
 * 只改变后续工具调用的执行主机与目录，不改变会话宿主、工作区、差异和终端。
 */
@Component
export struct MobileExecHostOption {
  @Prop sessionId: string = '';
  @State private hosts: ExecHostEntry[] = [];
  @State private selection: ExecHostSelection | undefined = undefined;
  @State private expanded: boolean = false;
  @State private picking: boolean = false;
  @State private pickHost: string = '';
  @State private listing: ExecHostListing | undefined = undefined;
  @State private busy: boolean = false;
  @State private error: string = '';
  private mounted: boolean = false;
  private epoch: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    this.epoch++;
    this.load();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.epoch++;
  }

  private connection(): Connection | undefined {
    try {
      return SessionHub.shared().terminalConnection();
    } catch (err) {
      return undefined;
    }
  }

  private async rpc(method: string, body: Record<string, Object>): Promise<RpcResult | undefined> {
    const connection: Connection | undefined = this.connection();
    const args: Object | undefined = buildArgs(method, body);
    if (connection === undefined || args === undefined) {
      return undefined;
    }
    try {
      return await connection.call(method, args, { timeoutMs: 30000, allowAuthRetry: false });
    } catch (err) {
      return undefined;
    }
  }

  private failure(result: RpcResult | undefined): string {
    if (result === undefined) {
      return 'failed';
    }
    return result.error !== undefined ? execHostFailure(result.error.code) : 'failed';
  }

  private async load(): Promise<void> {
    const token: number = this.epoch;
    this.hosts = [];
    this.selection = undefined;
    this.expanded = false;
    this.picking = false;
    this.listing = undefined;
    this.error = '';
    if (this.sessionId.length === 0) {
      return;
    }
    const body: Record<string, Object> = { 'sessionId': this.sessionId };
    const result: RpcResult | undefined = await this.rpc('execHostOption/state', body);
    if (!this.mounted || token !== this.epoch) {
      return;
    }
    if (result === undefined || !result.ok) {
      return;
    }
    const state: ExecHostState | undefined = parseExecHostState(result.value);
    if (state === undefined || state.hosts.length === 0) {
      return;
    }
    this.hosts = state.hosts;
    this.selection = state.selection;
  }

  private hostName(handle: string): string {
    for (let i = 0; i < this.hosts.length; i++) {
      if (this.hosts[i].handle === handle) {
        return this.hosts[i].name;
      }
    }
    return handle;
  }

  private selectionLabel(): string {
    if (this.selection === undefined) {
      return '';
    }
    return this.hostName(this.selection.host) + ' · ' + this.selection.cwd;
  }

  private errorText(): Resource {
    if (this.error === 'unknown-host') {
      return $r('app.string.mobile_exec_host_unknown');
    }
    if (this.error === 'not-directory') {
      return $r('app.string.mobile_exec_host_not_directory');
    }
    if (this.error === 'unavailable') {
      return $r('app.string.mobile_exec_host_unavailable');
    }
    if (this.error === 'refused') {
      return $r('app.string.mobile_exec_host_refused');
    }
    return $r('app.string.mobile_exec_host_failed');
  }

  private dirs(): ExecHostDir[] {
    return this.listing === undefined ? [] : this.listing.dirs;
  }

  private crumbs(): ExecHostDir[] {
    return this.listing === undefined ? [] : this.listing.crumbs;
  }

  private currentPath(): string {
    return this.listing === undefined ? '' : this.listing.path;
  }

  private listingTruncated(): boolean {
    return this.listing !== undefined && this.listing.truncated;
  }

  private toggle(): void {
    if (this.busy) {
      return;
    }
    this.expanded = !this.expanded;
    this.picking = false;
    this.listing = undefined;
    this.error = '';
  }

  private chooseHost(handle: string): void {
    if (this.busy) {
      return;
    }
    if (handle === EXEC_HOST_LOCAL) {
      this.selectLocal();
      return;
    }
    this.pickHost = handle;
    this.picking = true;
    this.listing = undefined;
    this.error = '';
    this.loadDirs(undefined);
  }

  private backToHosts(): void {
    if (this.busy) {
      return;
    }
    this.picking = false;
    this.listing = undefined;
    this.error = '';
  }

  private async loadDirs(path: string | undefined): Promise<void> {
    if (this.pickHost.length === 0) {
      return;
    }
    this.busy = true;
    this.error = '';
    const token: number = this.epoch;
    const body: Record<string, Object> = path === undefined
      ? { 'handle': this.pickHost }
      : { 'handle': this.pickHost, 'path': path };
    const result: RpcResult | undefined = await this.rpc('execHostOption/listDirectories', body);
    if (!this.mounted || token !== this.epoch) {
      return;
    }
    this.busy = false;
    if (result === undefined || !result.ok) {
      this.error = this.failure(result);
      return;
    }
    const listing: ExecHostListing | undefined = parseExecHostListing(result.value);
    if (listing === undefined) {
      this.error = 'failed';
      return;
    }
    this.listing = listing;
  }

  private async selectLocal(): Promise<void> {
    if (this.busy || this.sessionId.length === 0) {
      return;
    }
    this.busy = true;
    this.error = '';
    const token: number = this.epoch;
    const body: Record<string, Object> = { 'sessionId': this.sessionId };
    const result: RpcResult | undefined = await this.rpc('execHostOption/clearSelection', body);
    if (!this.mounted || token !== this.epoch) {
      return;
    }
    this.busy = false;
    if (result === undefined || !result.ok) {
      this.error = this.failure(result);
      return;
    }
    this.selection = undefined;
    this.expanded = false;
    this.picking = false;
    this.listing = undefined;
  }

  private async commitSelection(): Promise<void> {
    const listing: ExecHostListing | undefined = this.listing;
    if (this.busy || this.sessionId.length === 0 || listing === undefined || this.pickHost.length === 0) {
      return;
    }
    this.busy = true;
    this.error = '';
    const token: number = this.epoch;
    const body: Record<string, Object> = {
      'sessionId': this.sessionId, 'handle': this.pickHost, 'cwd': listing.path
    };
    const result: RpcResult | undefined = await this.rpc('execHostOption/setSelection', body);
    if (!this.mounted || token !== this.epoch) {
      return;
    }
    this.busy = false;
    if (result === undefined || !result.ok) {
      this.error = this.failure(result);
      return;
    }
    const committed: ExecHostSelection | undefined = parseExecHostSelection(result.value);
    if (committed === undefined) {
      this.error = 'failed';
      return;
    }
    this.selection = committed;
    this.expanded = false;
    this.picking = false;
    this.listing = undefined;
  }

  @Builder
  HostRow(label: ResourceStr, selected: boolean, action: () => void) {
    Row({ space: 10 }) {
      Text(label).fontSize(14).fontColor(Light.TEXT).layoutWeight(1).maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (selected) {
        SymbolGlyph($r('sys.symbol.checkmark')).fontSize(14).fontColor([Light.ACCENT])
      }
    }
    .height(42)
    .width('100%')
    .padding({ left: 10, right: 10 })
    .borderRadius(10)
    .stateStyles({ pressed: { .backgroundColor(Light.DIVIDER) } })
    .onClick(action)
  }

  @Builder
  ErrorLine() {
    if (this.error.length > 0) {
      Text(this.errorText())
        .width('100%')
        .fontSize(12)
        .lineHeight(17)
        .fontColor(Light.DANGER)
    }
  }

  @Builder
  DirectoryPicker() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Text(this.hostName(this.pickHost)).fontSize(13).fontWeight(600).fontColor(Light.TEXT)
        Text(this.currentPath()).fontSize(12).fontColor(Light.TEXT_TERTIARY).layoutWeight(1).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      if (this.crumbs().length > 0) {
        Scroll() {
          Row({ space: 6 }) {
            ForEach(this.crumbs(), (crumb: ExecHostDir): void => {
              Text(crumb.name)
                .fontSize(12)
                .fontColor(this.listing !== undefined && this.listing.path === crumb.path ? Light.ACCENT : neutralText())
                .padding({ left: 8, right: 8, top: 5, bottom: 5 })
                .borderRadius(9)
                .backgroundColor(Light.DIVIDER)
                .onClick((): void => { this.loadDirs(crumb.path); })
            }, (crumb: ExecHostDir): string => crumb.path)
          }
        }
        .width('100%')
        .scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
      }
      if (this.busy) {
        LoadingProgress().height(20).width(20).color(Light.ACCENT)
      } else {
        ForEach(this.dirs(), (dir: ExecHostDir): void => {
          Row({ space: 8 }) {
            Text(dir.name).fontSize(14).fontColor(dir.hidden ? Light.TEXT_TERTIARY : Light.TEXT)
              .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize(11).fontColor([Light.TEXT_TERTIARY])
          }
          .height(40)
          .width('100%')
          .padding({ left: 4, right: 6 })
          .stateStyles({ pressed: { .backgroundColor(Light.DIVIDER) } })
          .onClick((): void => { this.loadDirs(dir.path); })
        }, (dir: ExecHostDir): string => dir.path)
        if (this.dirs().length === 0 && this.error.length === 0 && this.listing !== undefined) {
          Text($r('app.string.mobile_exec_host_empty'))
            .fontSize(12).fontColor(Light.TEXT_TERTIARY).width('100%')
        }
        if (this.listingTruncated()) {
          Text($r('app.string.mobile_exec_host_truncated'))
            .fontSize(12).fontColor(Light.TEXT_TERTIARY).width('100%')
        }
      }
      this.ErrorLine()
      Row({ space: 8 }) {
        Button() {
          Text($r('app.string.mobile_exec_host_cancel'))
            .fontSize(14).fontWeight(600).fontColor(neutralText())
        }
        .height(42)
        .layoutWeight(1)
        .padding(0)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
        .systemMaterial(actionButtonMaterial(neutralTint()))
        .enabled(!this.busy)
        .onClick((): void => { this.backToHosts(); })
        Button() {
          Text($r('app.string.mobile_exec_host_here'))
            .fontSize(14).fontWeight(600).fontColor(Color.White)
        }
        .height(42)
        .layoutWeight(1)
        .padding(0)
        .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
        .systemMaterial(actionButtonMaterial(accentTint()))
        .enabled(!this.busy && this.listing !== undefined)
        .onClick((): void => { this.commitSelection(); })
      }
      .width('100%')
    }
    .width('100%')
  }

  @Builder
  HostList() {
    Column({ space: 2 }) {
      this.HostRow($r('app.string.mobile_exec_host_local'), this.selection === undefined, (): void => {
        this.chooseHost(EXEC_HOST_LOCAL);
      })
      ForEach(this.hosts, (host: ExecHostEntry): void => {
        this.HostRow(host.name, this.selection !== undefined && this.selection.host === host.handle, (): void => {
          this.chooseHost(host.handle);
        })
      }, (host: ExecHostEntry): string => host.handle)
    }
    .width('100%')
  }

  build() {
    Column({ space: 10 }) {
      if (this.hosts.length > 0) {
        Column() {
          Row({ space: 12 }) {
            Column({ space: 2 }) {
              Text($r('app.string.mobile_exec_host_title'))
                .fontSize(15).fontColor(Light.TEXT).width('100%')
              if (this.selection === undefined) {
                Text($r('app.string.mobile_exec_host_local'))
                  .fontSize(12).fontColor(Light.TEXT_TERTIARY).width('100%').maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              } else {
                Text(this.selectionLabel())
                  .fontSize(12).fontColor(Light.TEXT_TERTIARY).width('100%').maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
            SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
              .fontSize(11).fontColor([Light.TEXT_TERTIARY])
          }
          .height(52)
          .width('100%')
          .padding({ left: 13, right: 13 })
          .accessibilityGroup(true)
          .stateStyles({ pressed: { .backgroundColor(Light.DIVIDER) } })
          .onClick((): void => { this.toggle(); })
          if (this.expanded) {
            Divider().strokeWidth(0.5).color(Light.DIVIDER).margin({ left: 13, right: 13 })
            Column({ space: 8 }) {
              Text($r('app.string.mobile_exec_host_hint'))
                .fontSize(12).lineHeight(17).fontColor(Light.TEXT_TERTIARY).width('100%')
              if (this.picking) {
                this.DirectoryPicker()
              } else {
                this.HostList()
                if (this.busy) {
                  LoadingProgress().height(20).width(20).color(Light.ACCENT)
                }
                this.ErrorLine()
              }
            }
            .width('100%')
            .padding({ left: 10, right: 10, top: 10, bottom: 12 })
          }
        }
        .width('100%')
        .borderRadius(16)
        .clip(true)
        .backgroundColor(Light.PRESS_BG)
      }
    }
    .width('100%')
  }
}
