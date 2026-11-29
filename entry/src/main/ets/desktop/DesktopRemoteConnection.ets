import { pasteboard, systemDateTime } from '@kit.BasicServicesKit';
import type { RpcResult } from 'connection';
import type { DesktopHostActions } from './DesktopHostActions';
import { DesktopRemoteConnectionModel, emptyDesktopRemoteConnection } from './DesktopRemoteConnectionModel';
import type { DesktopRemoteConnectionView, DesktopRemotePairing } from './DesktopRemoteConnectionModel';

async function copyRemoteAddress(text: string): Promise<boolean> {
  try {
    await pasteboard.getSystemPasteboard().setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text));
    return true;
  } catch (_) { return false; }
}

@Component
export struct DesktopRemoteConnection {
  host?: DesktopHostActions;
  @State private view: DesktopRemoteConnectionView = emptyDesktopRemoteConnection();
  private model?: DesktopRemoteConnectionModel;

  aboutToAppear(): void {
    const host = this.host;
    if (host === undefined) { return; }
    const model = new DesktopRemoteConnectionModel(
      (method: string, body: Record<string, Object | null>): Promise<RpcResult> => host.call(method, body, 15000, undefined, true),
      copyRemoteAddress, (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
      (view: DesktopRemoteConnectionView): void => { if (this.host === host) { this.view = view; } });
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

  private pairingMessage(): Resource {
    switch (this.view.pairingNotice) {
      case 'approved': return $r('app.string.desktop_remote_connection_pairing_approved');
      case 'denied': return $r('app.string.desktop_remote_connection_pairing_denied');
      case 'unavailable': return $r('app.string.desktop_remote_connection_pairing_unavailable');
      default: return $r('app.string.desktop_remote_connection_pairing_failed');
    }
  }

  @Builder
  private Caution(label: Resource) {
    Text(label).fontSize(13).lineHeight(19).width('100%').fontColor($r('sys.color.font_secondary'))
      .padding(10).borderRadius(8).backgroundColor($r('app.color.workspace_selection'))
  }

  @Builder
  private CredentialWarning(link: boolean) {
    Column({ space: 4 }) {
      Text(link ? $r('app.string.desktop_remote_connection_link_warning_title') :
        $r('app.string.desktop_remote_connection_warning_title')).fontSize(13).fontWeight(FontWeight.Medium)
      Text(link ? $r('app.string.desktop_remote_connection_link_warning') :
        $r('app.string.desktop_remote_connection_warning')).fontSize(13).lineHeight(19)
        .fontColor($r('sys.color.font_secondary'))
      if (this.view.http) {
        Text($r('app.string.desktop_remote_connection_http_warning')).fontSize(13).lineHeight(19)
          .fontColor($r('sys.color.font_secondary'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(10).borderRadius(8)
      .backgroundColor($r('app.color.workspace_selection'))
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
      Text($r('app.string.desktop_remote_connection_address_title')).fontSize(15).fontWeight(FontWeight.Medium)
      if (this.view.phase === 'loading' && !this.view.address) {
        LoadingProgress().width(20).height(20).key('desktopRemoteConnectionLoading')
          .accessibilityText($r('app.string.desktop_remote_connection_loading'))
      }
      if (this.view.availability !== 'available' && this.view.statusError) { this.StatusProblem() }
      if (this.view.address) {
        Row({ space: 8 }) {
          Text(this.view.address).key('desktopRemoteConnectionAddress').fontSize(13).fontFamily('monospace')
            .layoutWeight(1).maxLines(2).wordBreak(WordBreak.BREAK_ALL).textOverflow({ overflow: TextOverflow.Ellipsis })
          Button($r('app.string.desktop_remote_connection_copy'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopRemoteConnectionCopy').enabled(!this.view.linkBusy)
            .onClick((): void => { this.model?.copy(); })
        }.width('100%')
      }
      if (this.view.linkNotice) {
        Text(this.view.linkNotice === 'copied' ? $r('app.string.desktop_remote_connection_copied') :
          $r('app.string.desktop_remote_connection_copy_failed')).key('desktopRemoteConnectionCopyNotice')
          .fontSize(13).fontColor($r('sys.color.font_secondary'))
      }
      if (this.view.linkWarning) { this.CredentialWarning(true) }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .borderWidth(0.5).borderColor($r('app.color.workspace_border'))
  }

  @Builder
  private Invitation() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text($r('app.string.desktop_remote_connection_qr_title')).fontSize(15).fontWeight(FontWeight.Medium).layoutWeight(1)
        Button(this.view.hasTicket || this.view.phase === 'used' || this.view.phase === 'expired' || this.view.phase === 'replaced' ?
          $r('app.string.desktop_remote_connection_regenerate') : $r('app.string.desktop_remote_connection_generate'),
          { buttonStyle: ButtonStyleMode.EMPHASIZED }).key('desktopRemoteConnectionGenerate').enabled(!this.waiting())
          .onClick((): void => { this.model?.create(); })
        if (this.view.hasTicket || this.view.phase === 'creating') {
          Button($r('app.string.desktop_remote_connection_cancel'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopRemoteConnectionCancel').enabled(!this.waiting())
            .onClick((): void => { this.model?.cancel(); })
        }
      }.width('100%')
      if (this.view.ticketAddress) {
        Row() {
          QRCode(this.view.ticketAddress).width(220).height(220).color(Color.Black).backgroundColor(Color.White)
            .key('desktopRemoteConnectionQr').accessibilityText($r('app.string.desktop_remote_connection_qr'))
        }.width('100%').justifyContent(FlexAlign.Center)
        Text($r('app.string.desktop_remote_connection_expires', String(this.view.seconds)))
          .key('desktopRemoteConnectionExpiry').fontSize(13).fontColor($r('sys.color.font_secondary'))
        this.CredentialWarning(false)
      } else if (this.waiting()) {
        LoadingProgress().width(20).height(20).key('desktopRemoteConnectionQrBusy')
          .accessibilityText(this.view.phase === 'cancelling' ? $r('app.string.desktop_remote_connection_cancelling') :
            (this.view.phase === 'creating' ? $r('app.string.desktop_remote_connection_creating') :
              $r('app.string.desktop_remote_connection_loading')))
      } else if (this.view.phase === 'expired' || this.view.phase === 'used' || this.view.phase === 'replaced') {
        Text(this.view.phase === 'expired' ? $r('app.string.desktop_remote_connection_expired') :
          (this.view.phase === 'used' ? $r('app.string.desktop_remote_connection_used') : $r('app.string.desktop_remote_connection_replaced')))
          .key('desktopRemoteConnectionQrOutcome').fontSize(13).fontColor($r('sys.color.font_secondary'))
      }
      if (this.view.statusError) { this.StatusProblem() }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .borderWidth(0.5).borderColor($r('app.color.workspace_border'))
  }

  @Builder
  private Pairing() {
    Column({ space: 10 }) {
      Text($r('app.string.desktop_remote_connection_pairing_title')).fontSize(15).fontWeight(FontWeight.Medium)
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
      if (this.view.pairingNotice) {
        Text(this.pairingMessage()).key('desktopRemoteConnectionPairNotice').fontSize(13).lineHeight(19)
          .fontColor($r('sys.color.font_secondary'))
      }
      ForEach(this.view.pairing, (row: DesktopRemotePairing): void => {
        Row({ space: 8 }) {
          Column({ space: 4 }) {
            Text($r('app.string.desktop_remote_connection_pairing_code')).fontSize(12)
              .fontColor($r('sys.color.font_secondary'))
            Text(row.code.slice(0, 4) + ' ' + row.code.slice(4)).fontSize(15).fontFamily('monospace')
              .key('desktopRemoteConnectionPairCode-' + row.id)
            Row({ space: 5 }) {
              Text($r('app.string.desktop_remote_connection_pairing_source')).fontSize(12)
                .fontColor($r('sys.color.font_secondary'))
              Text(row.sourceIp || $r('app.string.desktop_remote_connection_pairing_unknown')).fontSize(12)
                .fontColor($r('sys.color.font_secondary')).wordBreak(WordBreak.BREAK_ALL)
            }.width('100%')
          }.layoutWeight(1).alignItems(HorizontalAlign.Start)
          Button($r('app.string.desktop_remote_connection_pairing_approve'), { buttonStyle: ButtonStyleMode.EMPHASIZED })
            .key('desktopRemoteConnectionPairAllow-' + row.id).enabled(!this.view.pairingBusy)
            .onClick((): void => { this.model?.decide(row.id, 'allow'); })
          Button($r('app.string.desktop_remote_connection_pairing_deny'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .key('desktopRemoteConnectionPairDeny-' + row.id).enabled(!this.view.pairingBusy)
            .onClick((): void => { this.model?.decide(row.id, 'deny'); })
        }.width('100%').padding({ top: 7, bottom: 7 })
      }, (row: DesktopRemotePairing): string => row.id)
    }.key('desktopRemoteConnectionPairing').width('100%').alignItems(HorizontalAlign.Start).padding(12).borderRadius(12)
      .borderWidth(0.5).borderColor($r('app.color.workspace_border'))
  }

  build() {
    Column({ space: 14 }) {
      Text($r('app.string.desktop_remote_connection_title')).fontSize(20).fontWeight(FontWeight.Medium)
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
