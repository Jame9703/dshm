/**
 * 手机会话摘要行的紧凑状态指示（对齐 .52 dsh-client-ui-workspace Rows.tsx）：
 * 待用户操作（审批/回答/计划）优先，其次运行中、失败、未读。
 * 约 20vp 的固定占位；仅用静态主题色圆点或图标，不常驻动画。
 */
import { Light } from './MobileTheme';
import { WebUiGlyph, WebUiIcon } from './WebUiIcon';

@Component
export struct MobileSessionIndicator {
  @Prop unread: boolean = false;
  @Prop failed: boolean = false;
  @Prop running: boolean = false;
  @Prop pending: string = '';

  private state(): string {
    if (this.pending === 'approval' || this.pending === 'question' || this.pending === 'plan') {
      return this.pending;
    }
    if (this.running) {
      return 'running';
    }
    if (this.failed) {
      return 'failed';
    }
    if (this.unread) {
      return 'unread';
    }
    return 'idle';
  }

  private label(): Resource {
    const state: string = this.state();
    if (state === 'approval') {
      return $r('app.string.mobile_session_status_approval');
    }
    if (state === 'question') {
      return $r('app.string.mobile_session_status_question');
    }
    if (state === 'plan') {
      return $r('app.string.mobile_session_status_plan');
    }
    if (state === 'running') {
      return $r('app.string.mobile_session_status_running');
    }
    if (state === 'failed') {
      return $r('app.string.mobile_session_status_failed');
    }
    return $r('app.string.mobile_session_status_unread');
  }

  build() {
    if (this.state() === 'idle') {
      Stack()
        .width(20)
        .height(20)
        .accessibilityLevel('no-hide-descendants')
    } else {
      Stack({ alignContent: Alignment.Center }) {
        if (this.state() === 'approval') {
          SymbolGlyph($r('sys.symbol.exclamationmark_circle'))
            .fontSize(16)
            .fontColor([Light.WARNING])
        } else if (this.state() === 'question') {
          WebUiIcon({ glyph: WebUiGlyph.QUESTION, iconSize: 16, color: Light.WARNING, strokeWidth: 1.25 })
        } else if (this.state() === 'plan') {
          WebUiIcon({ glyph: WebUiGlyph.PLAN, iconSize: 16, color: Light.WARNING, strokeWidth: 1.25 })
        } else if (this.state() === 'running') {
          Circle()
            .width(13)
            .height(13)
            .fillOpacity(0)
            .stroke(Light.TEXT_SECONDARY)
            .strokeWidth(1.8)
        } else if (this.state() === 'failed') {
          Circle()
            .width(8)
            .height(8)
            .fill(Light.DANGER)
        } else {
          Circle()
            .width(6)
            .height(6)
            .fill(Light.ACCENT)
        }
      }
      .width(20)
      .height(20)
      .accessibilityGroup(true)
      .accessibilityText(this.label())
    }
  }
}