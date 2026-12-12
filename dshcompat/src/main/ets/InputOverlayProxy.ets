/**
 * Narrow native contract for the desktop conversation input overlay.
 *
 * A capture is an opaque snapshot bound to the active session, draft and
 * selection. The insert call must compare that same state before replacing
 * text, and must never submit or send the conversation.
 */
export interface InputOverlayProxy {
  /** Capture the current composer insertion state as an opaque JSON string. */
  captureInputOverlay(): string;
  /** Insert text only while the captured composer state still matches. */
  insertInputOverlayText(snapshot: string, text: string): boolean;
  /**
   * 输入区右侧插件控件的一次性动作令牌（`conversation.input.right`）：
   * 空串 = 宿主拒绝，页面收到空串后不得再发提交。
   * 令牌只对签发那一刻的会话 / 草稿版本 / 文档世代有效，**无论提交成败都立刻作废**。
   */
  captureInputRightAction(): string;
  /**
   * 用上面的令牌请求宿主走既有冻结发送链提交插件控件给出的文本。
   * 令牌不匹配 / 状态已变 / 文本非法一律返回 false，**失败不发送、不改原生草稿**。
   */
  submitInputRightAction(snapshot: string, text: string): boolean;
}

/** Explicit method allowlist used by bridge registration and its static gate. */
export const INPUT_OVERLAY_PROXY_METHODS: string[] = [
  'captureInputOverlay',
  'insertInputOverlayText',
  'captureInputRightAction',
  'submitInputRightAction'
];
