import { COMPOSER_TEXTAREA_MAX_LINES } from "./config";

export function calculateComposerTextareaHeight({
  lineHeight,
  scrollHeight,
  verticalPadding,
  verticalBorder
}: {
  lineHeight: number;
  scrollHeight: number;
  verticalPadding: number;
  verticalBorder: number;
}): { height: number; overflowY: "auto" | "hidden" } {
  const chrome = verticalPadding + verticalBorder;
  // scrollHeight is an integer even when the font's line height is fractional.
  const wantedLines = Math.max(1, Math.ceil((scrollHeight - verticalPadding - 1) / lineHeight));
  return {
    height: Math.min(wantedLines, COMPOSER_TEXTAREA_MAX_LINES) * lineHeight + chrome,
    overflowY: wantedLines > COMPOSER_TEXTAREA_MAX_LINES ? "auto" : "hidden"
  };
}
