/** 消息页与首页共用的单次扫描请求。只在用户选择操作时挂载。 */
import { deviceInfo } from '@kit.BasicServicesKit';
import { DocumentScanner, DocumentScannerConfig, DocumentScannerController, DocType, SaveOption } from '@kit.VisionKit';
import { OcrService, SCAN_PAGE_LIMIT, ScanSaveKind, readScanSelection } from 'platform';
import type { ScanSelection } from 'platform';

export type MobileScanResult = ScanSelection;

export function mobileScanAvailable(mode: string): boolean {
  try {
    if (mode === 'ocr' || mode === 'recognize') {
      if (!canIUse('SystemCapability.AI.OCR.TextRecognition')) {
        return false;
      }
      if (mode === 'ocr') {
        return true;
      }
    }
    if (mode !== 'document' && mode !== 'sheet' && mode !== 'recognize') {
      return false;
    }
    if (!canIUse('SystemCapability.AI.Component.DocScan')) {
      return false;
    }
    // 旧系统没有单独的表格探测接口，收到回调时仍须核对输出格式。
    if (mode === 'sheet' && deviceInfo.sdkApiVersion >= 26) {
      return new DocumentScannerController().isSheetDetectionSupported();
    }
    return true;
  } catch (err) {
    return false;
  }
}

function scanConfig(mode: string): DocumentScannerConfig {
  const config: DocumentScannerConfig = new DocumentScannerConfig();
  config.maxShotCount = SCAN_PAGE_LIMIT;
  if (mode === 'sheet') {
    config.supportType = [DocType.SHEET];
    config.saveOptions = [SaveOption.EXCEL];
  } else {
    config.supportType = [DocType.DOC];
    config.saveOptions = mode === 'recognize' ? [SaveOption.JPG] : [SaveOption.JPG, SaveOption.PDF];
  }
  return config;
}

function scanNotice(status: string): MobileScanResult {
  return { status: status, files: [], text: '', failedCount: 0 };
}

async function scanResult(mode: string, code: number, format: SaveOption, uris: string[],
  current: () => boolean): Promise<MobileScanResult> {
  if (code === -1) {
    return scanNotice('cancelled');
  }
  if (code !== 200 || uris.length === 0) {
    return scanNotice('failed');
  }
  // 部分设备在不支持表格时自动切换为 DOC，不把普通图片伪装成工作簿。
  if (mode === 'sheet') {
    return format === SaveOption.EXCEL
      ? await readScanSelection(uris, ScanSaveKind.EXCEL, false, current) : scanNotice('unsupported');
  }
  if (format === SaveOption.JPG) {
    return await readScanSelection(uris, ScanSaveKind.JPG, mode === 'recognize', current);
  }
  if (mode === 'document' && format === SaveOption.PDF) {
    return await readScanSelection(uris, ScanSaveKind.PDF, false, current);
  }
  return scanNotice('failed');
}

@Component
export struct MobileScanner {
  @Prop mode: string = '';
  @Prop requestId: number = 0;
  onResult: (id: number, result: MobileScanResult) => void = (_id: number, _result: MobileScanResult): void => {};
  @State private showScanner: boolean = false;
  private startedId: number = -1;
  private mounted: boolean = false;

  aboutToAppear(): void {
    this.mounted = true;
    this.startedId = this.requestId;
    if (!mobileScanAvailable(this.mode)) {
      Promise.resolve().then((): void => { this.finish(scanNotice('unsupported')); });
    } else if (this.mode === 'ocr') {
      this.pickText();
    } else {
      this.showScanner = true;
    }
  }

  aboutToDisappear(): void {
    this.mounted = false;
  }

  private current(): boolean {
    return this.mounted && this.requestId === this.startedId;
  }

  private finish(result: MobileScanResult): void {
    if (this.current()) {
      this.mounted = false;
      this.onResult(this.startedId, result);
    }
  }

  private async pickText(): Promise<void> {
    try {
      const text: string | undefined = await OcrService.pickImageText((): boolean => this.current());
      if (text === undefined) {
        this.finish(scanNotice('cancelled'));
      } else if (text.trim().length === 0) {
        this.finish(scanNotice('empty'));
      } else {
        this.finish({ status: 'ok', files: [], text: text, failedCount: 0 });
      }
    } catch (err) {
      this.finish(scanNotice('failed'));
    }
  }

  private accept(code: number, format: SaveOption, uris: string[]): void {
    if (!this.current() || !this.showScanner) {
      return;
    }
    this.showScanner = false;
    scanResult(this.mode, code, format, uris, (): boolean => this.current())
      .then((result: MobileScanResult): void => { this.finish(result); })
      .catch((_err: Object): void => { this.finish(scanNotice('failed')); });
  }

  build() {
    Stack() {
      if (this.showScanner) {
        DocumentScanner({
          scannerConfig: scanConfig(this.mode),
          onResult: (code: number, saveType: SaveOption, uris: string[]): void => {
            this.accept(code, saveType, uris);
          }
        })
      } else {
        LoadingProgress()
          .width(32)
          .height(32)
      }
    }
    .width('100%')
    .height('100%')
  }
}
