export const LINK_VERSION = 1;
/** One message of 20 MB ended a link at Fly, so data goes in pieces. */
export const PIECE_BYTES = 64 * 1024;
/** What one connection can have on its way before its reader takes some of it. */
export const WINDOW_BYTES = 1024 * 1024;
export const SIGN_SECONDS = 10;
export const SILENT_SECONDS = 20;
