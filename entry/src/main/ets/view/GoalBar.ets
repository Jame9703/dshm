/**
 * 长期目标栏（官方 `ui-goal` 的目标栏形态）。
 *
 * ## 为什么它没有 props
 *
 * 它直接读中枢快照（`SessionHub.shared().snapshot()`）——与"可添加提供方"是同一先例：
 * 打开面板时会重新渲染，届时读到最新值；少穿两层状态，也**不会出现"状态与中枢不一致"**。
 * 抽成组件之后这条性质不变：它自足，宿主只决定"放在哪"。
 *
 * ## 三种情况分得很清（不把"没读到"说成"没有目标"）
 *
 * | 中枢给的 | 显示 |
 * |---|---|
 * | 有目标文本 | 目标文本（次要色） |
 * | 中枢说没有（`goalNote` 非空，例如"该会话当前没有长期目标"） | 如实显示那句话 |
 * | 形状未识别/失败 | `未读取`（三级色）——**这是最要紧的一条**：把"读不到"说成"没有"会让用户以为目标丢了 |
 */

import { Fs, SessionHub, Sp } from 'appstate';

@Component
export struct GoalBar {
  /**
   * 三种情况合成的**一行文本**：目标正文 / 中枢给的说明 / 「未读取」。
   *
   * 单独抽方法是为了让 build() 里只出现一个实参——嵌套三元 + 资源收窄写在 JSX
   * 参数位置会让 ArkTS 解析器把链式 .fontSize 挂到三元分支上（实测报
   * 「',' expected」与「Property 'fontSize' does not exist on type 'string | Resource'」）。
   */
  private goalLine(): ResourceStr {
    const snap = SessionHub.shared().snapshot();
    if (snap.goalText.length > 0) {
      return snap.goalText;
    }
    if (this.hasText(snap.goalNote)) {
      return snap.goalNote;
    }
    return $r('app.string.desktop_goal_unread');
  }

  /** `goalNote` 是 `ResourceStr`：纯字符串要判空，资源一律视为有内容 */
  private hasText(value: ResourceStr): boolean {
    if (typeof value === 'string') {
      return value.length > 0;
    }
    return true;
  }

  private goalColor(): Resource {
    return SessionHub.shared().snapshot().goalText.length > 0
      ? $r('sys.color.font_secondary')
      : $r('sys.color.font_tertiary');
  }

  build() {
    Row({ space: Sp.S }) {
      Text($r('app.string.desktop_goal_title'))
        .fontSize(Fs.CAPTION)
        .layoutWeight(1)
      Text(this.goalLine())
        .fontSize(Fs.CAPTION)
        .fontColor(this.goalColor())
        .layoutWeight(2)
        .maxLines(3)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .width('100%')
  }
}
