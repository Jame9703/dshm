/** 一轮的实测 token 明细。独立组件只在用户点按后创建。 */
import type { ReplyUsage, ReplyUsageRoute, ReplyCounts } from 'appstate';
import { Light } from './MobileTheme';

export function tokenLabel(value: number): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function cacheRate(counts: ReplyCounts): string {
  const input: number = counts.totalTokens - counts.outputTokens;
  if (input <= 0 || counts.cacheReadTokens === undefined) {
    return '';
  }
  const rate: number = 100 * counts.cacheReadTokens / input;
  if (rate > 99.9 && rate < 100) { return '>99.9%'; }
  if (rate > 0 && rate < 0.1) { return '<0.1%'; }
  return rate.toFixed(1) + '%';
}

@Component
export struct MobileReplyUsage {
  @Prop usage: ReplyUsage;

  @Builder
  Metric(label: Resource, count: number, color: string) {
    Row({ space: 11 }) {
      Circle().width(7).height(7).fill(color)
      Text(label)
        .fontSize(14)
        .fontColor(Light.TEXT_SECONDARY)
        .layoutWeight(1)
      Text(tokenLabel(count))
        .fontWeight(FontWeight.Medium)
        .fontSize(14)
        .fontColor(Light.TEXT)
    }
    .width('100%')
    .constraintSize({ minHeight: 32 })
  }

  @Builder
  Counts(counts: ReplyCounts) {
    Column({ space: 2 }) {
      if (counts.totalTokens > 0) {
        Row() {
          if (counts.uncachedInputTokens > 0) {
            Row().height(7).layoutWeight(counts.uncachedInputTokens).backgroundColor(Light.ACCENT)
          }
          if (counts.cacheReadTokens !== undefined && counts.cacheReadTokens > 0) {
            Row().height(7).layoutWeight(counts.cacheReadTokens).backgroundColor(Light.SUCCESS)
          }
          if (counts.cacheWriteTokens !== undefined && counts.cacheWriteTokens > 0) {
            Row().height(7).layoutWeight(counts.cacheWriteTokens).backgroundColor(Light.WARNING)
          }
          if (counts.outputTokens > 0) {
            Row().height(7).layoutWeight(counts.outputTokens).backgroundColor('#9874E6')
          }
          if (this.unknownCount(counts) > 0) {
            Row().height(7).layoutWeight(this.unknownCount(counts)).backgroundColor(Light.TEXT_TERTIARY)
          }
        }
        .height(7)
        .width('100%')
        .borderRadius(4)
        .clip(true)
        .margin({ top: 10, bottom: 8 })
      }
      this.Metric($r('app.string.mobile_usage_input'), counts.uncachedInputTokens, Light.ACCENT)
      if (counts.cacheReadTokens !== undefined) {
        this.Metric($r('app.string.mobile_usage_hit'), counts.cacheReadTokens, Light.SUCCESS)
      }
      if (counts.cacheWriteTokens !== undefined) {
        this.Metric($r('app.string.mobile_usage_fill'), counts.cacheWriteTokens, Light.WARNING)
      }
      this.Metric($r('app.string.mobile_usage_out'), counts.outputTokens, '#9874E6')
      if (counts.reasoningTokens !== undefined && counts.reasoningTokens > 0) {
        Text($r('app.string.mobile_usage_reason', tokenLabel(counts.reasoningTokens)))
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .alignSelf(ItemAlign.End)
      }
      if (this.unknownCount(counts) > 0) {
        this.Metric($r('app.string.mobile_usage_unknown'), this.unknownCount(counts), Light.TEXT_TERTIARY)
      }
    }
    .width('100%')
  }

  private unknownCount(counts: ReplyCounts): number {
    return Math.max(0, counts.totalTokens - counts.uncachedInputTokens - counts.outputTokens
      - (counts.cacheReadTokens ?? 0) - (counts.cacheWriteTokens ?? 0));
  }

  @Builder
  Route(row: ReplyUsageRoute) {
    Column({ space: 4 }) {
      Text(row.model)
        .fontWeight(FontWeight.Medium)
        .fontSize(15)
        .fontColor(Light.TEXT)
        .wordBreak(WordBreak.BREAK_ALL)
      Text(row.provider + '  ·  ' + tokenLabel(row.totalTokens) + ' tokens')
        .fontSize(13)
        .fontColor(Light.TEXT_SECONDARY)
      this.Counts(row)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding(15)
    .borderRadius(18)
    .backgroundColor(Light.PRESS_BG)
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Row({ space: 6 }) {
          Text(tokenLabel(this.usage.totalTokens))
            .fontColor(Light.TEXT)
            .fontSize(30)
            .fontWeight(FontWeight.Bold)
          Text('tokens')
            .fontColor(Light.TEXT_SECONDARY)
            .fontSize(13)
          Blank()
          if (cacheRate(this.usage)) {
            Text($r('app.string.mobile_usage_rate', cacheRate(this.usage)))
              .fontSize(12)
              .fontColor(Light.SUCCESS)
              .padding({ top: 5, bottom: 5, left: 9, right: 9 })
              .borderRadius(14)
              .backgroundColor(Light.SUCCESS_SOFT)
          }
        }
        .width('100%')
        if (this.usage.routes !== undefined && this.usage.routes.length === 1) {
          Text(this.usage.routes[0].model + ' · ' + this.usage.routes[0].provider)
            .fontSize(14)
            .fontColor(Light.TEXT_SECONDARY)
            .wordBreak(WordBreak.BREAK_ALL)
        }
        this.Counts(this.usage)
        if (this.usage.routes !== undefined && this.usage.routes.length > 1) {
          Text($r('app.string.mobile_usage_models'))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
          ForEach(this.usage.routes, (row: ReplyUsageRoute) => {
            this.Route(row)
          }, (row: ReplyUsageRoute): string => JSON.stringify([row.provider, row.model]))
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start)
      .padding({ top: 6, bottom: 24, left: 20, right: 20 })
    }
    .width('100%')
    .layoutWeight(1)
    .align(Alignment.TopStart)
    .scrollBar(BarState.Auto)
  }
}

/** Occupancy uses provider-anchored pressure. Composition is a separate estimate, never an additive total. */
@Component
export struct MobileContextCard {
  @Prop used: number = 0;
  @Prop capacity: number = 0;
  @Prop system: number = -1;
  @Prop tools: number = -1;
  @Prop messages: number = -1;

  private composition(): number {
    if (this.system < 0 || this.tools < 0 || this.messages < 0) { return 0; }
    const count = this.system + this.tools + this.messages;
    return Number.isSafeInteger(count) ? count : 0;
  }

  private percent(): number {
    return this.capacity > 0 ? Math.min(100, Math.round(this.used / this.capacity * 100)) : 0;
  }

  @Builder
  Metric(label: Resource, count: number, color: string) {
    Row({ space: 8 }) {
      Circle().width(7).height(7).fill(color)
      Text(label).layoutWeight(1).fontSize(14).fontColor(Light.TEXT_SECONDARY)
      Text('≈ ' + tokenLabel(count)).fontSize(14).fontColor(Light.TEXT).fontWeight(FontWeight.Medium)
    }.width('100%').height(26)
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text($r('app.string.mobile_context_title')).fontSize(15).fontWeight(600).fontColor(Light.TEXT)
        Text(this.percent().toString() + '%').fontSize(15).fontWeight(600).fontColor(Light.ACCENT)
        Blank()
        Text('≈ ' + tokenLabel(this.used) + ' / ' + tokenLabel(this.capacity))
          .fontSize(13).minFontSize(10).maxFontSize(13).maxLines(1).fontColor(Light.TEXT_SECONDARY)
      }.width('100%')
      Row() {
        if (this.percent() > 0) {
          Row() {
            if (this.composition() > 0) {
              if (this.system > 0) { Row().layoutWeight(this.system).height(6).backgroundColor(Light.ACCENT) }
              if (this.tools > 0) { Row().layoutWeight(this.tools).height(6).backgroundColor(Light.WARNING) }
              if (this.messages > 0) { Row().layoutWeight(this.messages).height(6).backgroundColor(Light.SUCCESS) }
            } else {
              Row().width('100%').height(6).backgroundColor(Light.ACCENT)
            }
          }.width(this.percent().toString() + '%').height(6).borderRadius(3).clip(true)
        }
      }.width('100%').height(6).backgroundColor(Light.PRESS_BG).borderRadius(3)
      if (this.composition() > 0) {
        Column() {
          this.Metric($r('app.string.mobile_context_system'), this.system, Light.ACCENT)
          this.Metric($r('app.string.mobile_context_tools'), this.tools, Light.WARNING)
          this.Metric($r('app.string.mobile_context_messages'), this.messages, Light.SUCCESS)
        }.width('100%')
      }
    }.width('100%').padding(14).borderRadius(18).backgroundColor(Light.SURFACE)
      .border({ width: 0.5, color: Light.BORDER })
  }
}
