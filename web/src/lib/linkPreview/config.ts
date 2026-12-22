/** The pace and the sizes of a link preview. */

/** How long the pointer rests on a link before its preview opens. */
export const OPEN_DELAY_MS = 300;
/** The same wait while a preview is open, or was a moment ago. */
export const NEXT_DELAY_MS = 60;
/** How long after a preview closed the next link still opens after the short wait. */
export const RECENT_MS = 300;
/** How long the pointer can be off the link and off its preview, to cross the gap between them. */
export const LEAVE_MS = 90;

/** The space between the words and the preview. */
export const GAP = 6;
/** How far the preview starts to the left of the words. */
export const OUTDENT = 4;
/** The space a preview keeps to the edge of the window. */
export const MARGIN = 8;

/** The frame of a picture in a row, 300 px wide with its padding (LinkPreviewRow). */
export const PICTURE_FRAME = { width: 292, height: 150 };
/** A picture wider than this shows whole, because its middle alone says little. */
export const WIDEST_FILLED = 2.4;

/** How much of a file is read to find its name. */
export const HTML_HEAD_CHARACTERS = 64 * 1024;
export const MARKDOWN_HEAD_CHARACTERS = 16 * 1024;

/** The largest GIF or SVG that a preview loads. Panels makes no small picture of these. */
export const ORIGINAL_PICTURE_BYTES = 1024 * 1024;
/** How long after a "busy" answer the server is asked once more for a small picture. */
export const BUSY_RETRY_MS = 1000;
