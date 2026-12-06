import { pasteboard, systemDateTime } from '@kit.BasicServicesKit';
import type { RpcResult } from 'connection';
import type { DesktopHostActions } from './DesktopHostActions';
import { DesktopRemoteConnectionModel, emptyDesktopRemoteConnection } from './DesktopRemoteConnectionModel';
import type { DesktopRemoteConnectionView, DesktopRemotePairing } from './DesktopRemoteConnectionModel';
import type { DesktopRemoteFeedbackAccess } from './DesktopRemoteFeedback';

async function copyRemoteAddress(text: string): Promise<boolean> {
  try {
    await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text));
    return true;
  } catch (_) { return false; }
}

@Component
export struct DesktopRemoteConnection {
  host?: DesktopHostActions;
  feedback?: DesktopRemoteFeedbackAccess;
  @Prop codeFamily: string = 'monospace';
  @State private view: DesktopRemoteConnectionView = emptyDesktopRemoteConnection();
  private model?: DesktopRemoteConnectionModel;

  aboutToAppear(): void {
    const host = this.host;
    if (host === undefined) { return; }
    const model = new DesktopRemoteConnectionModel(
      (method: string, body: Record<string, Object | null>): Promise<RpcResult> => host.call(method, body, 15000, undefined, true),
      copyRemoteAddress, (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
      (view: DesktopRemoteConnectionView): void => { if (this.host === host) { this.view = view; } }, this.feedback);
    this.model = model;
    model.reload();
  }

  aboutToDisappear(): void {
    this.model?.stop();
    this.model = undefined;
    this.view = emptyDesktopRemoteConnection();
  }

  private waiting(): boolean {
    return this.view.phase === 'loading' || this.view.phase === 'creating' || this.view.phase === 'cancelling';
  }

  private statusProblem(): Resource {
    switch (this.view.statusError) {
      case 'create': return $r('app.string.desktop_remote_connection_create_failed');
      case 'cancel': return $r('app.string.desktop_remote_connection_cancel_failed');
      case 'status': return $r('app.string.desktop_remote_connection_status_failed');
      default: return $r('app.string.desktop_remote_connection_load_failed');
    }
  }

  @Builder
  private Caution(label: Resource) {
    // WebUI dsh-client-remote-connection/src/client/RemoteConnectionSection.module.css:190-198
    // `.caution{padding:12px;border:0.5px 40% warn;border-radius:lg(16);background:state-warn-tertiary}`
    // + :58-67 `.warning{13/20}`；底色对应原生 desktop_approval_warning_background，描边取 warning。
    Text(label).fontSize(13).lineHeight(20).width('100%').fontColor($r('sys.color.font_secondary'))
      .padding(12).borderRadius(16)
      .border({ width: 0.5, color: $r('sys.color.warning') })
      .backgroundColor($r('app.color.desktop_approval_warning_background'))
  }

  @Builder
  private CredentialWarning(link: boolean) {
    // 同 RemoteConnectionSection.module.css:190-224：`.caution`（padding 12 / r16 / 0.5 warn 描边 /
    // state-warn-tertiary）+ `.cautionBody{gap:4}` + `.cautionTitle{13/20/500}` + `.warning{13/20 secondary}`。
    // 图标 `.cautionIcon` 为结构新增，本批不画。
    Column({ space: 4 }) {
      Text(link ? $r('app.string.desktop_remote_connection_link_warning_title') :
        $r('app.string.desktop_remote_connection_warning_title')).fontSize(13).lineHeight(20)
        .fontWeight(FontWeight.Medium)
      Text(link ? $r('app.string.desktop_remote_connection_link_warning') :
        $r('app.string.desktop_remote_connection_warning')).fontSize(13).lineHeight(20)
        .fontColor($r('sys.color.font_secondary'))
      if (this.view.http) {
        Text($r('app.string.desktop_remote_connection_http_warning')).fontSize(13).lineHeight(20)
          .fontColor($r('sys.color.font_secondary'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(16)
      .border({ width: 0.5, color: $r('sys.color.warning') })
      .backgroundColor($r('app.color.desktop_approval_warning_background'))
  }

  @Builder
  private StatusProblem() {
    Text(this.statusProblem()).fontSize(13).lineHeight(19).fontColor($r('app.color.workspace_status_error'))
      .key('desktopRemoteConnectionStatusError').width('100%')
    if (this.view.statusError === 'load' || this.view.statusError === 'status') {
      Button($r('app.string.desktop_remote_connection_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
        .key('desktopRemoteConnectionRetry').onClick((): void => { this.model?.reload(); })
    }
  }

  @Builder
  private Address() {
    Column({ space: 10 }) {
      Text($r('app.string.desktop_remote_connection_address_title')).fontSize(14).fontWeight(FontWeight.Medium)
      if (this.view.phase === 'loading' && !this.view.address) {
        LoadingProgress().width(20).height(20).key('desktopRemoteConnectionLoading')
          .accessibilityText($r('app.string.desktop_remote_connection_loading'))
      }
      if (this.view.availability !== 'available' && this.view.statusError) { this.StatusProblem() }
      if (this.view.address) {
        Row({ space: 8 }) {
          Text(this.view.address).key('desktopRemoteConnectionAddress').fontSize(13).fontFamily(this.codeFamily)
            .layoutWeight(1).maxLines(2).wordBreak(WordBreak.BREAK_ALL).textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.desktop_remote_connection_copy'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopRemoteConnectionCopy').enabled(!this.view.linkBusy)
            .onClick((): void => { this.model?.copy(); })
        }.width('100%')
      }
      if (this.view.linkWarning) { this.CredentialWarning(true) }
      // WebUI RemoteConnectionSection.module.css:74-84 `.card{padding:16px;border-radius:xl(20);
      // border:0.5px settings-card-stroke}`（原生 workspace_border / workspace_panel 同族）。
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).borderRadius(20)
      .borderWidth(0.5).borderColor($r('app.color.workspace_border'))
  }

  @Builder
  private InvitationPreview() {
    Column({ space: 10 }) {
      Row() {
        Stack({ alignContent: Alignment.Center }) {
          if (this.view.ticketAddress) {
            QRCode(this.view.ticketAddress).width('100%').height('100%').color(Color.Black).backgroundColor(Color.White)
              .borderRadius(8).key('desktopRemoteConnectionQr')
              .accessibilityText($r('app.string.desktop_remote_connection_qr'))
          } else {
            LoadingProgress().width(20).height(20).key('desktopRemoteConnectionQrBusy')
              .accessibilityText(this.view.phase === 'cancelling' ? $r('app.string.desktop_remote_connection_cancelling') :
                (this.view.phase === 'creating' ? $r('app.string.desktop_remote_connection_creating') :
                  $r('app.string.desktop_remote_connection_loading')))
          }
        }.key('desktopRemoteConnectionQrFrame').width('100%').constraintSize({ maxWidth: 240 }).aspectRatio(1)
      }.width('100%').justifyContent(FlexAlign.Center)
      Column({ space: 10 }) {
        Text($r('app.string.desktop_remote_connection_expires', String(this.view.seconds)))
          .key('desktopRemoteConnectionExpiry').fontSize(13).fontColor($r('sys.color.font_secondary'))
        this.CredentialWarning(false)
      }.key('desktopRemoteConnectionQrDetails').width('100%').alignItems(HorizontalAlign.Start)
        .visibility(this.view.ticketAddress || this.view.retainDetails ? Visibility.Visible : Visibility.Hidden)
        .accessibilityLevel(this.view.ticketAddress || this.view.retainDetails ? 'auto' : 'no-hide-descendants')
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  private Invitation() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_remote_connection_qr_title')).fontSize(14).lineHeight(22).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button(this.view.hasTicket || this.view.retainDetails || this.view.phase === 'used' ||
          this.view.phase === 'expired' || this.view.phase === 'replaced' ?
          $r('app.string.desktop_remote_connection_regenerate') : $r('app.string.desktop_remote_connection_generate'),
          { buttonStyle: ButtonStyleMode.EMPHASIZED }).key('desktopRemoteConnectionGenerate').enabled(!this.waiting())
          .onClick((): void => { this.model?.create(); })
        if (this.view.hasTicket || this.view.phase === 'creating') {
          Button($r('app.string.desktop_remote_connection_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopRemoteConnectionCancel').enabled(!this.waiting())
            .onClick((): void => { this.model?.cancel(); })
        }
      }.width('100%')
      if (this.view.ticketAddress || this.waiting()) {
        this.InvitationPreview()
      } else if (this.view.phase === 'expired' || this.view.phase === 'used' || this.view.phase === 'replaced') {
        Text(this.view.phase === 'expired' ? $r('app.string.desktop_remote_connection_expired') :
          (this.view.phase === 'used' ? $r('app.string.desktop_remote_connection_used') : $r('app.string.desktop_remote_connection_replaced')))
          .key('desktopRemoteConnectionQrOutcome').fontSize(13).fontColor($r('sys.color.font_secondary'))
      }
      if (this.view.statusError) { this.StatusProblem() }
      // 同上 RemoteConnectionSection.module.css:74-84 `.card{padding:16px;border-radius:xl(20)}`。
    }.width('100%').alignItems(HorizontalAlign.Start).padding(16).borderRadius(20)
      .borderWidth(0.5).borderColor($r('app.color.workspace_border'))
  }

  @Builder
  private Pairing() {
    Column({ space: 10 }) {
      Text($r('app.string.desktop_remote_connection_pairing_title')).fontSize(14).fontWeight(FontWeight.Medium)
      Text($r('app.string.desktop_remote_connection_pairing_description')).fontSize(13).lineHeight(19)
        .fontColor($r('sys.color.font_secondary'))
      if (this.view.pairing.length > 0) { this.Caution($r('app.string.desktop_remote_connection_pairing_permission')) }
      if (this.view.pairingError) {
        Text($r('app.string.desktop_remote_connection_pairing_read_failed')).fontSize(13)
          .fontColor($r('app.color.workspace_status_error'))
        Button($r('app.string.desktop_remote_connection_pairing_retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .key('desktopRemoteConnectionPairRetry').onClick((): void => { this.model?.readPairing(); })
      } else if (this.view.pairingLoading && !this.view.pairingVisible) {
        LoadingProgress().width(20).height(20).accessibilityText($r('app.string.desktop_remote_connection_pairing_loading'))
      }
      ForEach(this.view.pairing, (row: DesktopRemotePairing): void => {
        // WebUI 配对请求行 dsh-client-remote-connection/src/client/PairingRequests.module.css:20-36
        // `.request{gap:12;padding:12px;border:0.5px border-l2;border-radius:md(12)}`、`.details{gap:8}`、
        // :46-52 `.code{16px/24;letter-spacing:2px}`、:54-59 `.sourceIp{gap:4px 8px}`（.section 13/20）。
        Row({ space: 12 }) {
          Column({ space: 8 }) {
            Text($r('app.string.desktop_remote_connection_pairing_code')).fontSize(12)
              .fontColor($r('sys.color.font_secondary'))
            Text(row.code.slice(0, 4) + ' ' + row.code.slice(4)).fontSize(16).lineHeight(24)
              .letterSpacing(2).fontFamily(this.codeFamily)
              .key('desktopRemoteConnectionPairCode-' + row.id)
            Row({ space: 8 }) {
              Text($r('app.string.desktop_remote_connection_pairing_source')).fontSize(13)
                .fontColor($r('sys.color.font_secondary'))
              Text(row.sourceIp || $r('app.string.desktop_remote_connection_pairing_unknown')).fontSize(13)
                .fontColor($r('sys.color.font_secondary')).wordBreak(WordBreak.BREAK_ALL)
            }.width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Button($r('app.string.desktop_remote_connection_pairing_approve'), { buttonStyle: ButtonStyleMode.EMPHASIZED })
            .key('desktopRemoteConnectionPairAllow-' + row.id).enabled(!this.view.pairingBusy)
            .onClick((): void => { this.model?.decide(row.id, 'allow'); })
          Button($r('app.string.desktop_remote_connection_pairing_deny'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopRemoteConnectionPairDeny-' + row.id).enabled(!this.view.pairingBusy)
            .onClick((): void => { this.model?.decide(row.id, 'deny'); })
        }.width('100%').padding(12).borderRadius(12)
          .border({ width: 0.5, color: $r('app.color.workspace_border') })
      }, (row: DesktopRemotePairing): string => row.id)
    }.key('desktopRemoteConnectionPairing').width('100%').alignItems(HorizontalAlign.Start).padding(16).borderRadius(20)
      .borderWidth(0.5).borderColor($r('app.color.workspace_border'))
  }

  build() {
    Column({ space: 14 }) {
      // WebUI RemoteConnectionSection.module.css:39-45 `.title{font-size:16px;line-height:24px;font-weight:500}`；
      // 原为 20 号，和插件页一级标题同为 20，层级冲突。
      Text($r('app.string.desktop_remote_connection_title')).fontSize(16).lineHeight(24).fontWeight(FontWeight.Medium)
      if (this.view.availability === 'available') {
        Text($r('app.string.desktop_remote_connection_address_description')).fontSize(13).lineHeight(19)
          .fontColor($r('sys.color.font_secondary'))
      } else if (this.view.availability) {
        Column() {
          this.Caution(this.view.availability === 'unreachable-host' ? $r('app.string.desktop_remote_connection_unreachable') :
            $r('app.string.desktop_remote_connection_untrusted'))
        }.width('100%').key('desktopRemoteConnectionUnavailable')
      }
      this.Address()
      if (this.view.availability === 'available') { this.Invitation() }
      if (this.view.pairingVisible || this.view.pairingLoading || this.view.pairingError) { this.Pairing() }
    }.key('desktopRemoteConnection').width('100%').alignItems(HorizontalAlign.Start)
  }
}
