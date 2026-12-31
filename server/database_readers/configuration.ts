/** Heap of the reader that takes long reads. A search holds the text of every Ticket at once. */
export const LONG_READER_HEAP_MB = 512;
export const SHORT_READER_HEAP_MB = 256;
export const CONVERSATION_READER_HEAP_MB = 256;
/** The writer keeps 1,000. A reader runs fewer different statements. */
export const READER_STATEMENT_LIMIT = 200;

/** How often the server asks how full the database log is. */
export const LOG_CHECK_INTERVAL_MS = 60_000;
/** 256 MB of 4 KB pages. Below that, the log starts again by itself between reads. */
export const LOG_GAP_PAGES = 65_536;
/** The long reader pauses first, and may finish one read. Short reads continue meanwhile. */
export const LONG_READER_PAUSE_MS = 5_000;
export const SHORT_READER_PAUSE_MS = 500;
