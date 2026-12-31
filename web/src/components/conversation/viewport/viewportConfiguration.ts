export const NEAR_NEWEST_LINE_PIXELS = 48;

export const SENT_MESSAGE_TOP_GAP_PIXELS = 32;

/** Between the field of a page in which a person types and the message box. */
export const FIELD_GAP_PIXELS = 16;

/**
 * The newest line's bottom gap keeps a message's hover time and Copy unclipped, and
 * ConversationViewport's thread bottom padding matches it.
 */
export const NEWEST_LINE_BOTTOM_GAP_PIXELS = 32;

export const REPLY_LINE_MOVE_MS = 120;

/** A saved text address cannot hide an open conversation beyond this active wait. */
export const TEXT_RESTORATION_WAIT_MS = 5_000;

/** An open stays hidden while its visible tail finishes presenting, but never beyond this
 *  wait: a body that never finishes is revealed at the newest line and placed again when it does. */
export const ENTRY_PRESENTATION_WAIT_MS = 2_500;

export type ConversationJump = { label: string; go: (button: HTMLButtonElement | null) => void };

/** Enough recent rows for the first layout pass. The viewport checks the actual height. */
export const INITIAL_TRANSCRIPT_ROWS = 14;
export const TRANSCRIPT_ROWS_PER_FRAME = 10;
