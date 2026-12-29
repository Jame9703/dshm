import { MobileSheetActions } from './MobileSheetActions';
import { util } from '@kit.ArkTS';
import { picker, fileIo as fs } from '@kit.CoreFileKit';
import type { common } from '@kit.AbilityKit';
import type { SessionDownload, SessionDownloadResult } from 'connection';
import { formatBytes } from 'appstate';
import { actionButtonMaterial, copyText, immersiveMaterialSupported } from 'platform';
import { Light, accentTint, neutralText, neutralTint } from './MobileTheme';

/** 系统保存框已授权的目标。所有权改变、短写、同步或关闭失败都不报告成功。 */
export async function writeExport(uri: string, bytes: ArrayBuffer, current: () => boolean): Promise<boolean> {
  if (!uri || !bytes.byteLength || !current()) { return false; }
  const file = await fs.open(uri, fs.OpenMode.WRITE_ONLY);
  try {
    if (!current()) { return false; }
    await fs.truncate(file.fd, 0);
    if (!current()) { return false; }
    const written: number = await fs.write(file.fd, bytes);
    if (written !== bytes.byteLength) { return false; }
    await fs.fsync(file.fd);
    const info: fs.Stat = await fs.stat(file.fd);
    return current() && info.size === written;
  } finally {
    await fs.close(file);
  }
}

function exportName(zip: boolean, now: Date): string {
  const timestamp: string = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return 'DSHM-' + timestamp + (zip ? '.zip' : '.md');
}

@Component
export struct MobileSessionExport {
  @Prop sessionId: string = '';
  @Prop host: number = -1;
  @Prop initialZip: boolean = false;
  valid: (id: string, host: number) => boolean = (_id: string, _host: number): boolean => false;
  start: (id: string, host: number, format: string) => SessionDownload | undefined =
    (_id: string, _host: number, _format: string): SessionDownload | undefined => undefined;
  onSaved: (id: string, host: number) => void = (_id: string, _host: number): void => {};
  canInteract: () => boolean = (): boolean => false;
  @State private zip: boolean = false;
  @State private phase: string = '';
  @State private exportBytes: number = 0;
  private active: boolean = false;
  private bytes: ArrayBuffer | undefined = undefined;
  private preparedId: string = '';
  private preparedHost: number = -1;
  private operation: number = 0;
  private download: SessionDownload | undefined = undefined;

  aboutToAppear(): void {
    this.active = true;
    this.zip = this.initialZip;
  }

  aboutToDisappear(): void {
    this.active = false;
    this.reset();
  }

  private reset(): void {
    this.operation++;
    this.preparedId = '';
    this.preparedHost = -1;
    this.download?.cancel();
    this.download = undefined;
    this.bytes = undefined;
    this.exportBytes = 0;
    this.phase = '';
  }

  private busy(): boolean {
    return this.phase === 'loading' || this.phase === 'saving' || this.phase === 'copying';
  }

  private choose(zip: boolean): void {
    if (!this.busy() && this.zip !== zip) {
      this.reset();
      this.zip = zip;
    }
  }

  private async prepare(): Promise<void> {
    const id: string = this.sessionId;
    const host: number = this.host;
    if (!this.active || this.busy() || this.bytes !== undefined || !this.valid(id, host)) { return; }
    this.phase = 'loading';
    const ticket: number = ++this.operation;
    let download: SessionDownload | undefined = undefined;
    try {
      download = this.start(id, host, this.zip ? 'zip' : 'markdown');
    } catch (err) {
      this.phase = 'failed';
      return;
    }
    this.download = download;
    if (download === undefined) { this.phase = 'unavailable'; return; }
    let result: SessionDownloadResult;
    try {
      result = await download.result;
    } catch (err) {
      result = { ok: false, error: 'failed' };
    }
    if (!this.active || this.operation !== ticket || this.download !== download) { return; }
    this.download = undefined;
    if (!this.valid(id, host) || this.sessionId !== id || this.host !== host) { this.phase = 'stale'; return; }
    if (!result.ok || result.bytes === undefined || !result.bytes.byteLength) {
      this.phase = result.error || 'failed';
      return;
    }
    this.preparedId = id;
    this.preparedHost = host;
    this.bytes = result.bytes;
    this.exportBytes = this.bytes.byteLength;
    this.phase = 'ready';
  }

  // Copy the exact Markdown export, including turns not mounted in the message list.
  // A copy must never acknowledge a typed export command or consume the current draft.
  private async copyMarkdown(): Promise<void> {
    if (!this.active || this.busy() || this.zip || !this.canInteract() || this.phase === 'stale') return;
    const id = this.sessionId;
    const host = this.host;
    if (!this.valid(id, host)) return;
    if (!this.bytes) {
      const expected = this.operation + 1;
      await this.prepare();
      if (this.operation !== expected) return;
    }
    const bytes = this.bytes;
    if (!bytes || !this.active || this.busy() || this.zip || !this.canInteract()) return;
    if (this.preparedId !== id || this.preparedHost !== host || this.sessionId !== id ||
      this.host !== host || !this.valid(id, host)) {
      this.reset();
      this.phase = 'stale';
      return;
    }
    const ticket = ++this.operation;
    this.phase = 'copying';
    let copied = false;
    try {
      const text = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(bytes));
      if (text.length && this.canInteract() && this.valid(id, host)) copied = await copyText(text);
    } catch (_err) { /* Keep the prepared bytes available for saving. */ }
    if (!this.active || ticket !== this.operation || this.bytes !== bytes) return;
    if (this.sessionId !== id || this.host !== host || !this.valid(id, host)) {
      this.reset();
      this.phase = 'stale';
      return;
    }
    this.phase = copied ? 'copied' : 'copy-failed';
  }

  // A slow download must not launch a picker over a different sheet or a background app.
  private async saveFile(): Promise<void> {
    if (!this.active || this.busy() || this.phase === 'stale' || !this.canInteract()) { return; }
    if (!this.bytes) {
      const ticket = this.operation + 1;
      await this.prepare();
      if (ticket !== this.operation || !this.bytes || !this.canInteract()) { return; }
    }
    await this.save();
  }

  private async save(): Promise<void> {
    const bytes: ArrayBuffer | undefined = this.bytes;
    const id: string = this.sessionId;
    const host: number = this.host;
    if (this.busy() || !this.active || bytes === undefined) { return; }
    const ticket: number = ++this.operation;
    const owns = (): boolean => this.active && this.operation === ticket && this.bytes === bytes;
    const current = (): boolean => owns() && this.preparedId === id && this.preparedHost === host
      && this.sessionId === id && this.host === host && this.valid(id, host);
    if (!current()) { this.reset(); this.phase = 'stale'; return; }
    this.phase = 'saving';
    let selected: string = '';
    try {
      const context: common.Context | undefined = this.getUIContext().getHostContext();
      if (!context) { this.phase = 'invalid-target'; return; }
      const view = new picker.DocumentViewPicker(context);
      const uris: string[] = await view.save({ newFileNames: [exportName(this.zip, new Date())] });
      if (!current()) { return; }
      if (uris.length !== 1 || !uris[0]) { this.phase = 'ready'; return; }
      selected = uris[0];
      if (!await writeExport(selected, bytes, current)) {
        if (owns()) { this.phase = 'write-failed'; }
        return;
      }
      if (current()) {
        this.reset();
        this.onSaved(id, host);
      }
    } catch (err) {
      if (owns()) { this.phase = selected ? 'write-failed' : 'invalid-target'; }
    } finally {
      if (owns() && this.phase === 'saving') { this.phase = current() ? 'ready' : 'stale'; }
    }
  }

  private errorLabel(): Resource {
    if (this.phase === 'stale') { return $r('app.string.mobile_export_stale'); }
    if (this.phase === 'copy-failed') { return $r('app.string.mobile_export_copy_failed'); }
    if (this.phase === 'denied') { return $r('app.string.mobile_export_denied'); }
    if (this.phase === 'too-large') { return $r('app.string.mobile_export_size'); }
    if (this.phase === 'write-failed') { return $r('app.string.mobile_export_save_failed'); }
    if (this.phase === 'invalid-target') { return $r('app.string.mobile_export_target_failed'); }
    if (this.phase === 'unavailable' || this.phase === 'not-found') { return $r('app.string.mobile_export_unsupported'); }
    return $r('app.string.mobile_export_failed');
  }

  @Builder
  FormatRow(zip: boolean, name: Resource, hint: Resource) {
    Row({ space: 13 }) {
      if (this.zip === zip && this.busy()) {
        LoadingProgress().width(21).height(21).color(Light.ACCENT)
      } else {
        SymbolGlyph(zip ? $r('sys.symbol.archivebox') : $r('sys.symbol.doc_text'))
          .fontSize(21).fontColor([this.zip === zip ? Light.ACCENT : Light.TEXT_SECONDARY])
      }
      Column({ space: 3 }) {
        Text(name).fontWeight(FontWeight.Medium).fontSize(16).fontColor(Light.TEXT)
        Text(hint).fontSize(13).lineHeight(19).fontColor(Light.TEXT_SECONDARY)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)
      if (this.zip === zip) {
        if (this.exportBytes > 0) {
          Text(formatBytes(this.exportBytes)).fontSize(12).fontColor(Light.TEXT_SECONDARY)
        }
        SymbolGlyph($r('sys.symbol.checkmark')).fontSize(18).fontColor([Light.ACCENT])
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 64 })
    .padding({ left: 7, right: 7, top: 9, bottom: 9 })
    .borderRadius(14)
    .backgroundColor(Color.Transparent)
    .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
    .clickEffect(null)
    .enabled(!this.busy())
    .accessibilityGroup(true)
    .accessibilitySelected(this.zip === zip)
    .onClick((): void => { this.choose(zip); })
  }

  build() {
    Column({ space: 8 }) {
      Scroll() {
        Column({ space: 4 }) {
          this.FormatRow(false, $r('app.string.mobile_export_md'), $r('app.string.mobile_export_md_hint'))
          this.FormatRow(true, $r('app.string.mobile_export_zip'), $r('app.string.mobile_export_zip_hint'))
          Text(this.zip ? $r('app.string.mobile_export_privacy') : $r('app.string.mobile_export_md_privacy'))
            .fontSize(13).lineHeight(19).fontColor(Light.TEXT_SECONDARY)
            .margin({ left: 7, right: 7, top: 4 })
          if (this.phase && !this.busy() && this.phase !== 'ready' && this.phase !== 'copied') {
            Text(this.errorLabel()).fontSize(13).fontColor(Light.DANGER).margin({ left: 7, right: 7 })
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
      }
      .width('100%')
      .layoutWeight(1)
      .align(Alignment.TopStart)
      MobileSheetActions({ actionHeight: 48 }) {
        Row({ space: 10 }) {
          if (!this.zip) {
            Button(this.phase === 'copied' ? $r('app.string.mobile_export_copied') : $r('app.string.mobile_export_copy'))
              .height(48).layoutWeight(1).fontSize(15).fontWeight(600).padding(0)
              .fontColor(neutralText())
              .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.SURFACE_ALT)
              .systemMaterial(actionButtonMaterial(neutralTint()))
              .accessibilityText(this.phase === 'copied' ? $r('app.string.mobile_export_copied') : $r('app.string.mobile_export_copy_aria'))
              .enabled(!this.busy() && this.phase !== 'stale')
              .onClick((): void => { this.copyMarkdown().catch((_err: Object): void => {}); })
          }
          Button($r('app.string.mobile_export_save'))
          .fontSize(15)
          .fontWeight(600)
          .fontColor(Color.White)
          .height(48)
          .layoutWeight(1)
          .padding(0)
          .backgroundColor(immersiveMaterialSupported() ? Color.Transparent : Light.ACCENT)
          .systemMaterial(actionButtonMaterial(accentTint()))
          .enabled(!this.busy() && this.phase !== 'stale')
          .onClick((): void => { this.saveFile().catch((_err: Object): void => {}); })
        }
        .width('100%')
      }
    }
    .layoutWeight(1)
    .width('100%')
    .padding({ left: 17, right: 17, bottom: 15 })
  }
}
