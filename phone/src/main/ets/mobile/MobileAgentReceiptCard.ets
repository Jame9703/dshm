/**
 * 手机子代理控制回执卡（list_agents / list_subagent_models / wait_agent / send_message / interrupt_agent）。
 * 外层沉浸光感浮窗统一承载滚动、复制与查看技术详情，本卡只读呈现分组结果，不连接、不跳转、不执行操作。
 */
import type { AgentReceipt, AgentReceiptRow } from './MobileAgentReceipt';
import { Light } from './MobileTheme';

interface DisplayParts {
  title: string;
  detail: string;
}

/** 把“名称: 描述”拆成主标题与补充说明；没有冒号时整段作标题。 */
function splitDisplay(detail: string, fallback: string): DisplayParts {
  const raw = detail.trim();
  const text = raw.length > 0 ? raw : fallback.trim();
  const at = text.indexOf(': ');
  if (at > 0 && at + 2 < text.length) {
    return { title: text.slice(0, at), detail: text.slice(at + 2) };
  }
  return { title: text, detail: '' };
}

function isMainName(name: string): boolean {
  return name === 'lead' || name === 'root agent';
}

@Component
export struct MobileAgentReceiptCard {
  @Prop value: AgentReceipt = { kind: '', rows: [], running: -1, limit: -1 };

  private emptyLabel(): Resource {
    switch (this.value.kind) {
      case 'agents': return $r('app.string.mobile_agent_receipt_empty_agents');
      case 'providers': return $r('app.string.mobile_agent_receipt_empty_providers');
      case 'models': return $r('app.string.mobile_agent_receipt_empty_models');
      case 'efforts': return $r('app.string.mobile_agent_receipt_empty_efforts');
      case 'wait': return $r('app.string.mobile_agent_receipt_empty_wait');
      case 'delivery': return $r('app.string.mobile_agent_receipt_empty_delivery');
      case 'interrupt': return $r('app.string.mobile_agent_receipt_empty_interrupt');
      default: return $r('app.string.mobile_agent_receipt_empty_generic');
    }
  }

  private hasCapacity(): boolean {
    return this.value.kind === 'agents' && (this.value.running >= 0 || this.value.limit >= 0);
  }

  private capacityLabel(): ResourceStr {
    const running: number = this.value.running;
    const limit: number = this.value.limit;
    if (running >= 0 && limit >= 0) {
      return $r('app.string.mobile_agent_receipt_capacity_both', running, limit);
    }
    if (running >= 0) {
      return $r('app.string.mobile_agent_receipt_capacity_running', running);
    }
    return $r('app.string.mobile_agent_receipt_capacity_limit', limit);
  }

  private statusKnown(status: string): boolean {
    return status === 'running' || status === 'inactive' || status === 'corrupt' ||
      status === 'unsupported' || status === 'unavailable' || status === 'timeout' ||
      status === 'ended' || status === 'noProgress' || status === 'accepted' ||
      status === 'queued' || status === 'delivered' || status === 'requested';
  }

  private statusLabel(status: string): Resource {
    switch (status) {
      case 'running': return $r('app.string.mobile_agent_receipt_status_running');
      case 'inactive': return $r('app.string.mobile_agent_receipt_status_inactive');
      case 'corrupt': return $r('app.string.mobile_agent_receipt_status_corrupt');
      case 'unsupported': return $r('app.string.mobile_agent_receipt_status_unsupported');
      case 'unavailable': return $r('app.string.mobile_agent_receipt_status_unavailable');
      case 'timeout': return $r('app.string.mobile_agent_receipt_status_timeout');
      case 'ended': return $r('app.string.mobile_agent_receipt_status_ended');
      case 'noProgress': return $r('app.string.mobile_agent_receipt_status_no_progress');
      case 'accepted': return $r('app.string.mobile_agent_receipt_status_accepted');
      case 'queued': return $r('app.string.mobile_agent_receipt_status_queued');
      case 'delivered': return $r('app.string.mobile_agent_receipt_status_delivered');
      case 'requested': return $r('app.string.mobile_agent_receipt_status_requested');
      default: return $r('app.string.mobile_agent_receipt_status_unknown');
    }
  }

  private statusTone(status: string): string {
    if (status === 'running' || status === 'accepted') { return Light.ACCENT; }
    if (status === 'delivered') { return Light.SUCCESS; }
    if (status === 'corrupt' || status === 'timeout' || status === 'queued' || status === 'requested') {
      return Light.WARNING;
    }
    return Light.TEXT_SECONDARY;
  }

  private statusSoft(status: string): string {
    if (status === 'running' || status === 'accepted') { return Light.ACCENT_SOFT; }
    if (status === 'delivered') { return Light.SUCCESS_SOFT; }
    if (status === 'corrupt' || status === 'timeout' || status === 'queued' || status === 'requested') {
      return Light.WARNING_SOFT;
    }
    return Light.TRACK_BG;
  }

  private agentTitle(row: AgentReceiptRow): ResourceStr {
    if (row.primary) { return $r('app.string.mobile_agent_receipt_agent_main'); }
    const description = row.detail.trim();
    if (description.length > 0) { return description; }
    const name = row.title.trim();
    if (name.length > 0) { return name; }
    return $r('app.string.mobile_agent_receipt_agent_unnamed');
  }

  private agentDetail(row: AgentReceiptRow): ResourceStr {
    if (row.primary) { return $r('app.string.mobile_agent_receipt_agent_current'); }
    const name = row.title.trim();
    const description = row.detail.trim();
    if (name.length > 0 && name !== description) { return name; }
    return '';
  }

  private hasInterruptPrevious(status: string): boolean {
    return status === 'running' || status === 'inactive' || status === 'corrupt' ||
      status === 'unsupported' || status === 'unavailable';
  }

  private interruptPrevious(status: string): ResourceStr {
    switch (status) {
      case 'running': return $r('app.string.mobile_agent_receipt_previous_running');
      case 'inactive': return $r('app.string.mobile_agent_receipt_previous_inactive');
      case 'corrupt': return $r('app.string.mobile_agent_receipt_previous_corrupt');
      case 'unsupported': return $r('app.string.mobile_agent_receipt_previous_unsupported');
      case 'unavailable': return $r('app.string.mobile_agent_receipt_previous_unavailable');
      default: return '';
    }
  }

  private deliveryTitle(name: string): ResourceStr {
    const target = name.trim();
    if (isMainName(target)) { return $r('app.string.mobile_agent_receipt_delivery_main'); }
    if (target.length === 0) { return $r('app.string.mobile_agent_receipt_delivery_unknown'); }
    return $r('app.string.mobile_agent_receipt_delivery_target', target);
  }

  private interruptTitle(name: string): ResourceStr {
    const target = name.trim();
    if (isMainName(target)) { return $r('app.string.mobile_agent_receipt_interrupt_main'); }
    if (target.length === 0) { return $r('app.string.mobile_agent_receipt_interrupt_unknown'); }
    return $r('app.string.mobile_agent_receipt_interrupt_target', target);
  }

  private rowTitleText(row: AgentReceiptRow): ResourceStr {
    if (this.value.kind === 'efforts') {
      switch (row.title.toLowerCase()) {
        case 'none':
        case 'off': return $r('app.string.mobile_agent_level_none');
        case 'minimal': return $r('app.string.mobile_agent_level_minimal');
        case 'low': return $r('app.string.mobile_agent_level_low');
        case 'medium': return $r('app.string.mobile_agent_level_medium');
        case 'high': return $r('app.string.mobile_agent_level_high');
        case 'xhigh': return $r('app.string.mobile_agent_level_xhigh');
        case 'max': return $r('app.string.mobile_agent_level_max');
      }
    }
    if (this.value.kind === 'agents') { return this.agentTitle(row); }
    if (this.value.kind === 'providers') {
      const name = row.detail.trim();
      if (name.length > 0) { return name; }
      const id = row.title.trim();
      if (id.length > 0) { return id; }
      return $r('app.string.mobile_agent_receipt_untitled');
    }
    if (this.value.kind === 'models' || this.value.kind === 'efforts') {
      const parts: DisplayParts = splitDisplay(row.detail, row.title);
      if (parts.title.length > 0) { return parts.title; }
      return $r('app.string.mobile_agent_receipt_untitled');
    }
    if (this.value.kind === 'wait') { return $r('app.string.mobile_agent_receipt_wait_title'); }
    if (this.value.kind === 'delivery') { return this.deliveryTitle(row.title); }
    if (this.value.kind === 'interrupt') { return this.interruptTitle(row.title); }
    const fallback = row.title.trim();
    if (fallback.length > 0) { return fallback; }
    return $r('app.string.mobile_agent_receipt_untitled');
  }

  private rowHasDetail(row: AgentReceiptRow): boolean {
    if (this.value.kind === 'agents') {
      if (row.primary) { return true; }
      const name = row.title.trim();
      const description = row.detail.trim();
      return name.length > 0 && name !== description;
    }
    if (this.value.kind === 'providers') { return false; }
    if (this.value.kind === 'models' || this.value.kind === 'efforts') {
      const parts: DisplayParts = splitDisplay(row.detail, row.title);
      const detail = parts.detail.trim();
      return detail.length > 0 && detail !== parts.title.trim() && detail !== 'mep';
    }
    if (this.value.kind === 'wait') { return row.detail.trim().length > 0; }
    if (this.value.kind === 'delivery') {
      const detail = row.detail.trim();
      return detail.length > 0 && detail !== row.title.trim();
    }
    if (this.value.kind === 'interrupt') { return this.hasInterruptPrevious(row.detail); }
    const detail = row.detail.trim();
    return detail.length > 0 && detail !== row.title.trim();
  }

  private rowDetailText(row: AgentReceiptRow): ResourceStr {
    if (this.value.kind === 'agents') { return this.agentDetail(row); }
    if (this.value.kind === 'providers') { return ''; }
    if (this.value.kind === 'models' || this.value.kind === 'efforts') {
      const parts: DisplayParts = splitDisplay(row.detail, row.title);
      const detail = parts.detail.trim();
      if (detail.length > 0 && detail !== parts.title.trim()) { return detail; }
      return '';
    }
    if (this.value.kind === 'wait') { return row.detail.trim(); }
    if (this.value.kind === 'delivery') {
      const detail = row.detail.trim();
      if (detail.length > 0 && detail !== row.title.trim()) { return detail; }
      return '';
    }
    if (this.value.kind === 'interrupt') { return this.interruptPrevious(row.detail); }
    const detail = row.detail.trim();
    if (detail.length > 0 && detail !== row.title.trim()) { return detail; }
    return '';
  }

  private showDefault(row: AgentReceiptRow): boolean {
    return this.value.kind === 'efforts' && row.primary;
  }

  private detailMaxLines(): number {
    return this.value.kind === 'delivery' ? 3 : 2;
  }

  private hasInactiveNote(): boolean {
    if (this.value.kind !== 'agents') { return false; }
    for (const row of this.value.rows) {
      if (row.status === 'inactive') { return true; }
    }
    return false;
  }

  private hasInterruptNote(): boolean {
    if (this.value.kind !== 'interrupt') { return false; }
    for (const row of this.value.rows) {
      if (row.status === 'requested') { return true; }
    }
    return false;
  }

  @Builder
  RowView(row: AgentReceiptRow) {
    Column({ space: 4 }) {
      Row({ space: 8 }) {
        Row({ space: 6 }) {
          Text(this.rowTitleText(row))
            .fontSize(14)
            .fontWeight(FontWeight.Medium)
            .fontColor(Light.TEXT)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (this.showDefault(row)) {
            Text($r('app.string.mobile_agent_receipt_default'))
              .fontSize(11)
              .fontWeight(FontWeight.Medium)
              .fontColor(Light.ACCENT)
              .padding({ left: 6, right: 6, top: 1, bottom: 1 })
              .borderRadius(6)
              .backgroundColor(Light.ACCENT_SOFT)
          }
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center)
        if (this.statusKnown(row.status)) {
          Text(this.statusLabel(row.status))
            .fontSize(12)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.statusTone(row.status))
            .padding({ left: 8, right: 8, top: 3, bottom: 3 })
            .borderRadius(8)
            .backgroundColor(this.statusSoft(row.status))
            .maxLines(1)
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
      if (this.rowHasDetail(row)) {
        Text(this.rowDetailText(row))
          .fontSize(12)
          .lineHeight(18)
          .fontColor(Light.TEXT_SECONDARY)
          .maxLines(this.detailMaxLines())
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ top: 8, bottom: 8 })
    .accessibilityGroup(true)
  }

  build() {
    Column({ space: 6 }) {
      if (this.hasCapacity()) {
        Text(this.capacityLabel())
          .fontSize(12)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
      }
      if (this.value.rows.length === 0) {
        Text(this.emptyLabel())
          .fontSize(13)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
          .padding({ top: 2, bottom: 2 })
      } else {
        Column() {
          ForEach(this.value.rows, (row: AgentReceiptRow, index: number) => {
            if (index > 0) {
              Divider().color(Light.HAIRLINE).strokeWidth(0.6)
            }
            this.RowView(row)
          }, (row: AgentReceiptRow, index: number): string =>
            this.value.kind + '|' + index.toString() + '|' + row.title + '|' + row.detail + '|' + row.status)
        }
        .width('100%')
      }
      if (this.hasInactiveNote()) {
        Text($r('app.string.mobile_agent_receipt_inactive_note'))
          .fontSize(12)
          .lineHeight(18)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
      }
      if (this.hasInterruptNote()) {
        Text($r('app.string.mobile_agent_receipt_interrupt_note'))
          .fontSize(12)
          .lineHeight(18)
          .fontColor(Light.TEXT_SECONDARY)
          .width('100%')
      }
    }
    .width('100%')
    .padding(12)
    .borderRadius(16)
    .backgroundColor(Light.SURFACE_ALT)
    .alignItems(HorizontalAlign.Start)
  }
}
