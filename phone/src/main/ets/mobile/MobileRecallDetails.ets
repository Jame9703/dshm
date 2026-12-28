/**
 * 手机原生 · 跨会话召回引用统计（对齐 .52 ContextBody RecallBody）。
 * 仅消费结构化 SessionRecallStat：每会话 label、保留/省略条数与截断提示；
 * 不读取注入正文或任何内部标识。默认单行收起，点按展开明细，无浮窗与玻璃材质。
 */
import type { SessionRecallStat } from 'appstate';
import { Light } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

const MAX_RECALL_ROWS: number = 64;
const MAX_RECALL_LABEL_LENGTH: number = 256;
const MAX_RECALL_LABEL_TOTAL: number = 4096;

export interface MobileRecallTotals {
  sessions: number;
  retained: number;
  omitted: number;
  truncated: boolean;
}

/** 有界校验并复制统计，畸形条目直接跳过，不信任调用方。 */
export function sanitizeRecallStats(stats: SessionRecallStat[]): SessionRecallStat[] {
  const out: SessionRecallStat[] = [];
  if (!Array.isArray(stats)) {
    return out;
  }
  let total: number = 0;
  for (let i: number = 0; i < stats.length && i < MAX_RECALL_ROWS && out.length < MAX_RECALL_ROWS; i++) {
    const raw: SessionRecallStat | undefined = stats[i];
    if (raw === undefined || raw === null || typeof raw.label !== 'string') {
      continue;
    }
    if (raw.label.length === 0 || raw.label.length > MAX_RECALL_LABEL_LENGTH ||
      total + raw.label.length > MAX_RECALL_LABEL_TOTAL) {
      continue;
    }
    if (typeof raw.retained !== 'number' || !Number.isSafeInteger(raw.retained) || raw.retained < 0 ||
      typeof raw.omitted !== 'number' || !Number.isSafeInteger(raw.omitted) || raw.omitted < 0 ||
      typeof raw.truncated !== 'boolean') {
      continue;
    }
    total += raw.label.length;
    out.push({ label: raw.label, retained: raw.retained, omitted: raw.omitted, truncated: raw.truncated });
  }
  return out;
}

export function mobileRecallTotals(stats: SessionRecallStat[]): MobileRecallTotals {
  const safe: SessionRecallStat[] = sanitizeRecallStats(stats);
  let retained: number = 0;
  let omitted: number = 0;
  let truncated: boolean = false;
  for (let i: number = 0; i < safe.length; i++) {
    const stat: SessionRecallStat = safe[i];
    retained = Math.min(Number.MAX_SAFE_INTEGER, retained + stat.retained);
    omitted = Math.min(Number.MAX_SAFE_INTEGER, omitted + stat.omitted);
    if (stat.truncated) {
      truncated = true;
    }
  }
  return { sessions: safe.length, retained: retained, omitted: omitted, truncated: truncated };
}

export function formatRecallCount(value: number): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function mobileRecallRowKey(stat: SessionRecallStat, index: number): string {
  let hash: number = 0;
  for (let i: number = 0; i < stat.label.length; i++) {
    hash = (hash * 31 + stat.label.charCodeAt(i)) % 1000000007;
  }
  return `${index}:${stat.label.length}:${hash}:${stat.retained}:${stat.omitted}:${stat.truncated ? 1 : 0}`;
}

@Component
export struct MobileRecallDetails {
  @Prop stats: SessionRecallStat[] = [];
  @State private expanded: boolean = false;

  private rows(): SessionRecallStat[] {
    return sanitizeRecallStats(this.stats);
  }

  private totals(): MobileRecallTotals {
    return mobileRecallTotals(this.stats);
  }

  private headerAria(totals: MobileRecallTotals): Resource {
    const sessions: string = formatRecallCount(totals.sessions);
    const retained: string = formatRecallCount(totals.retained);
    const omitted: string = formatRecallCount(totals.omitted);
    if (this.expanded) {
      return totals.truncated
        ? $r('app.string.mobile_recall_details_expanded_truncated_aria', sessions, retained, omitted)
        : $r('app.string.mobile_recall_details_expanded_aria', sessions, retained, omitted);
    }
    return totals.truncated
      ? $r('app.string.mobile_recall_details_collapsed_truncated_aria', sessions, retained, omitted)
      : $r('app.string.mobile_recall_details_collapsed_aria', sessions, retained, omitted);
  }

  private rowAria(stat: SessionRecallStat): Resource {
    const retained: string = formatRecallCount(stat.retained);
    const omitted: string = formatRecallCount(stat.omitted);
    return stat.truncated
      ? $r('app.string.mobile_recall_details_row_truncated_aria', stat.label, retained, omitted)
      : $r('app.string.mobile_recall_details_row_aria', stat.label, retained, omitted);
  }

  private countsText(stat: SessionRecallStat): Resource {
    return $r('app.string.mobile_recall_details_counts', formatRecallCount(stat.retained),
      formatRecallCount(stat.omitted));
  }

  private toggleExpanded(): void {
    if (this.rows().length > 0) {
      this.expanded = !this.expanded;
    }
  }

  @Builder
  StatRow(stat: SessionRecallStat, index: number) {
    Row({ space: 6 }) {
      WebUiIcon({
        glyph: WebUiGlyph.LINK,
        iconSize: 13,
        color: stat.omitted > 0 || stat.truncated ? Light.WARNING : Light.TEXT_TERTIARY
      })
      Text(stat.label)
        .fontSize(13)
        .fontColor(Light.TEXT)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      Text(this.countsText(stat))
        .fontSize(11)
        .fontColor(stat.omitted > 0 ? Light.WARNING : Light.TEXT_SECONDARY)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      if (stat.truncated) {
        Text($r('app.string.mobile_recall_details_truncated'))
          .fontSize(10)
          .fontWeight(FontWeight.Medium)
          .fontColor(Light.WARNING)
          .maxLines(1)
          .padding({ left: 5, right: 5, top: 1, bottom: 1 })
          .borderRadius(5)
          .backgroundColor(Light.WARNING_SOFT)
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 30 })
    .padding({ left: 6, right: 6, top: 4, bottom: 4 })
    .alignItems(VerticalAlign.Center)
    .accessibilityGroup(true)
    .accessibilityText(this.rowAria(stat))
  }

  build() {
    Column() {
      if (this.rows().length > 0) {
        Row({ space: 6 }) {
          WebUiIcon({
            glyph: WebUiGlyph.LAYERS,
            iconSize: 15,
            color: this.totals().omitted > 0 ? Light.WARNING : Light.ACCENT
          })
          Text($r('app.string.mobile_recall_details_title'))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .maxLines(1)
          Text($r('app.string.mobile_recall_details_sessions', formatRecallCount(this.totals().sessions)))
            .fontSize(12)
            .fontColor(Light.TEXT_SECONDARY)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (this.totals().omitted > 0) {
            Text($r('app.string.mobile_recall_details_omitted', formatRecallCount(this.totals().omitted)))
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.WARNING)
              .maxLines(1)
              .padding({ left: 5, right: 5, top: 1, bottom: 1 })
              .borderRadius(5)
              .backgroundColor(Light.WARNING_SOFT)
          } else {
            Text($r('app.string.mobile_recall_details_kept', formatRecallCount(this.totals().retained)))
              .fontSize(11)
              .fontColor(Light.TEXT_SECONDARY)
              .maxLines(1)
          }
          if (this.totals().truncated) {
            Text($r('app.string.mobile_recall_details_truncated'))
              .fontSize(10)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.WARNING)
              .maxLines(1)
              .padding({ left: 5, right: 5, top: 1, bottom: 1 })
              .borderRadius(5)
              .backgroundColor(Light.WARNING_SOFT)
          }
          SymbolGlyph(this.expanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
            .fontSize(11)
            .fontColor([Light.TEXT_TERTIARY])
        }
        .width('100%')
        .constraintSize({ minHeight: 36 })
        .padding({ left: 8, right: 8, top: 5, bottom: 5 })
        .alignItems(VerticalAlign.Center)
        .borderRadius(11)
        .stateStyles({ pressed: { .backgroundColor(Light.PRESS_BG) } })
        .clickEffect(null)
        .accessibilityGroup(true)
        .accessibilityText(this.headerAria(this.totals()))
        .onClick((): void => {
          this.toggleExpanded();
        })
        if (this.expanded) {
          Column() {
            Divider()
              .strokeWidth(0.5)
              .color(Light.DIVIDER)
              .margin({ left: 22, right: 8 })
            ForEach(this.rows(), (stat: SessionRecallStat, index: number) => {
              this.StatRow(stat, index)
            }, (stat: SessionRecallStat, index: number): string => mobileRecallRowKey(stat, index))
          }
          .width('100%')
          .padding({ left: 2, right: 2, bottom: 4 })
        }
      }
    }
    .width('100%')
    .padding({ left: this.expanded ? 2 : 0, right: this.expanded ? 2 : 0, top: this.expanded ? 2 : 0,
      bottom: this.expanded ? 2 : 0 })
    .borderRadius(12)
    .backgroundColor(this.expanded ? Light.SURFACE_ALT : Color.Transparent)
    .border({ width: 0.5, color: this.expanded ? Light.TILE_BORDER : Color.Transparent })
  }
}