/**
 * 手机用户气泡内非交互的 @会话标签。
 * 只使用结构化校验后的标签列表，按 WebUI 最长标签优先高亮原文片段；
 * 不发起跳转、不读取或输出标识、不识别外部链接。
 */

export interface MobileReferenceRun {
  text: string;
  reference: boolean;
}

const MAX_REFERENCE_LABELS: number = 64;
const MAX_REFERENCE_LABEL_SCAN: number = 256;
const MAX_REFERENCE_LABEL_LENGTH: number = 256;
const MAX_REFERENCE_LABEL_TOTAL: number = 4096;
const MAX_REFERENCE_MATCHES: number = 256;
const MAX_REFERENCE_PROBES: number = 2048;

/** 过滤空值、超长与超量标签，去重后按长度降序稳定排序，保证首个匹配即最长。 */
export function normalizeReferenceLabels(labels: string[]): string[] {
  const out: string[] = [];
  if (!Array.isArray(labels)) {
    return out;
  }
  let total: number = 0;
  for (let i: number = 0; i < labels.length && i < MAX_REFERENCE_LABEL_SCAN && out.length < MAX_REFERENCE_LABELS; i++) {
    const raw: string = labels[i];
    if (raw.length === 0 || raw.length > MAX_REFERENCE_LABEL_LENGTH) {
      continue;
    }
    if (total + raw.length > MAX_REFERENCE_LABEL_TOTAL) {
      continue;
    }
    let duplicate: boolean = false;
    for (let j: number = 0; j < out.length; j++) {
      if (out[j] === raw) {
        duplicate = true;
        break;
      }
    }
    if (duplicate) {
      continue;
    }
    total += raw.length;
    out.push(raw);
  }
  for (let i: number = 1; i < out.length; i++) {
    const key: string = out[i];
    let j: number = i - 1;
    while (j >= 0 && out[j].length < key.length) {
      out[j + 1] = out[j];
      j--;
    }
    out[j + 1] = key;
  }
  return out;
}

/** 仅按 '@' 后的已验证标签切分原文；超出预算时剩余文本原样作为普通片段保留。 */
export function splitMobileReferenceText(text: string, labels: string[]): MobileReferenceRun[] {
  const runs: MobileReferenceRun[] = [];
  if (text.length === 0) {
    return runs;
  }
  const safe: string[] = normalizeReferenceLabels(labels);
  if (safe.length === 0) {
    runs.push({ text: text, reference: false });
    return runs;
  }
  let cursor: number = 0;
  let search: number = 0;
  let probes: number = 0;
  let matches: number = 0;
  while (search < text.length && probes < MAX_REFERENCE_PROBES && matches < MAX_REFERENCE_MATCHES) {
    const at: number = text.indexOf('@', search);
    if (at < 0) {
      break;
    }
    probes++;
    const labelStart: number = at + 1;
    let matched: string = '';
    for (let i: number = 0; i < safe.length; i++) {
      const label: string = safe[i];
      const end: number = labelStart + label.length;
      if (end > text.length) {
        continue;
      }
      if (text.startsWith(label, labelStart)) {
        matched = label;
        break;
      }
    }
    if (matched.length > 0) {
      if (at > cursor) {
        runs.push({ text: text.substring(cursor, at), reference: false });
      }
      runs.push({ text: text.substring(at, at + 1 + matched.length), reference: true });
      cursor = at + 1 + matched.length;
      search = cursor;
      matches++;
    } else {
      search = at + 1;
    }
  }
  if (cursor < text.length) {
    runs.push({ text: text.substring(cursor), reference: false });
  }
  return runs;
}

/** ForEach 稳定键：同长度不同正文也需换键，避免旧 Span 复用。 */
export function mobileReferenceRunKey(run: MobileReferenceRun, index: number): string {
  let hash: number = 0;
  for (let i: number = 0; i < run.text.length; i++) {
    hash = (hash * 31 + run.text.charCodeAt(i)) % 1000000007;
  }
  return `${index}:${run.reference ? 1 : 0}:${run.text.length}:${hash}`;
}

@Component
export struct MobileReferenceText {
  @Prop text: string = '';
  @Prop labels: string[] = [];
  @Prop family: string = '';
  @Prop bodySize: number = 15;
  @Prop dark: boolean = false;

  private runs(): MobileReferenceRun[] {
    return splitMobileReferenceText(this.text, this.labels);
  }

  private textColor(): string {
    return this.dark ? '#F2F2F2' : '#1E2025';
  }

  private referenceColor(): string {
    return this.dark ? '#A8C7FF' : '#1E46BE';
  }

  private referenceBackground(): string {
    return this.dark ? '#39445C' : '#DCE6FA';
  }

  build() {
    Text() {
      ForEach(this.runs(), (run: MobileReferenceRun, index: number) => {
        if (run.reference) {
          Span(run.text)
            .fontFamily(this.family)
            .fontSize(this.bodySize)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.referenceColor())
            .textBackgroundStyle({ color: this.referenceBackground(), radius: 6 })
        } else {
          Span(run.text)
            .fontFamily(this.family)
            .fontSize(this.bodySize)
            .fontColor(this.textColor())
        }
      }, (run: MobileReferenceRun, index: number): string => mobileReferenceRunKey(run, index))
    }
    .fontFamily(this.family)
    .fontSize(this.bodySize)
    .lineHeight(this.bodySize + 7)
    .fontColor(this.textColor())
    .copyOption(CopyOptions.LocalDevice)
  }
}