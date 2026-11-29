export interface DesktopMarkdownMathPicture {
  svg: string;
  uri: string;
  /** Geometry in em, independent of the current font size or display density. */
  width: number;
  height: number;
  baseline: number;
}

export type DesktopMarkdownMathRender = (tex: string, display: boolean, color: string) =>
  DesktopMarkdownMathPicture | undefined;

export function loadDesktopMarkdownMath(): Promise<DesktopMarkdownMathRender>;
