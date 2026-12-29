import type { AttachOutcome, PendingAttachment } from 'appstate';
import type { PickedFile } from 'platform';

/** 一次选择报告独占尚可重试的原件。按选择序号定位，不以同名文件或回执字符串代替对象。 */
export class MobileUploadRetry {
  private files: Map<number, PickedFile> = new Map<number, PickedFile>();
  private receipts: Map<number, PendingAttachment> = new Map<number, PendingAttachment>();
  private uploading: boolean = false;
  private disposed: boolean = false;

  remember(index: number, file: PickedFile): void {
    if (this.disposed) {
      file.snapshot?.release();
      return;
    }
    const previous = this.files.get(index);
    if (previous === file) { return; }
    previous?.snapshot?.release();
    this.files.set(index, file);
  }

  added(index: number, item: PendingAttachment): void {
    if (!this.disposed) { this.receipts.set(index, item); }
  }

  has(index: number): boolean {
    return this.files.has(index);
  }

  private nextAttachment(index: number): PendingAttachment | undefined {
    let next: number = Number.MAX_SAFE_INTEGER;
    this.receipts.forEach((_item: PendingAttachment, position: number): void => {
      if (position > index && position < next) { next = position; }
    });
    return this.receipts.get(next);
  }

  async retry(index: number, current: () => boolean,
    upload: (file: PickedFile, before: PendingAttachment | undefined) => Promise<AttachOutcome>): Promise<boolean> {
    const file = this.files.get(index);
    if (!file || this.uploading) { return false; }
    if (!current()) {
      this.dispose();
      return false;
    }
    // 上传中由此调用独占。报告即使在 await 期间关闭，也要等结果确定原件归属。
    this.files.delete(index);
    this.uploading = true;
    let outcome: AttachOutcome | undefined = undefined;
    try {
      outcome = await upload(file, this.nextAttachment(index));
    } catch (_err) {
      // 仅接受显式声明可重试的失败，不解析底层错误文案或重新打开 URI。
    } finally {
      this.uploading = false;
    }
    if (!this.disposed && !current()) { this.dispose(); }
    if (outcome?.ok) {
      // 成功后由 SessionHub 决定保留预览或释放快照，包括切换会话后迟到的成功。
      if (outcome.pending) { this.added(index, outcome.pending); }
      return !this.disposed;
    }
    if (!this.disposed && outcome?.retryable === true) {
      this.remember(index, file);
    } else {
      file.snapshot?.release();
    }
    return false;
  }

  dispose(): void {
    if (this.disposed) { return; }
    this.disposed = true;
    this.files.forEach((file: PickedFile): void => { file.snapshot?.release(); });
    this.files.clear();
    this.receipts.clear();
  }
}
