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
}

/** Explicit method allowlist used by bridge registration and its static gate. */
export const INPUT_OVERLAY_PROXY_METHODS: string[] = [
  'captureInputOverlay',
  'insertInputOverlayText'
];
