export const LINK_VERSION = 1;
/** One message of 20 MB ended a link at Fly, so data goes in pieces. */
export const PIECE_BYTES = 64 * 1024;
export const HEADER_BYTES = 9;
/** Each frame is one message of the WebSocket. */
export const LARGEST_MESSAGE_BYTES = HEADER_BYTES + PIECE_BYTES;
/** What one connection can have on its way before its reader takes some of it. */
export const WINDOW_BYTES = 1024 * 1024;
/** Machine code with much to do uses about 50 at the same time. */
export const MAX_CONNECTIONS = 128;
/** Frames that the accepting end holds until the stream takes them. An open connection has a few. */
export const MAX_WAITING_FRAMES = 8 * MAX_CONNECTIONS;
export const SIGN_SECONDS = 10;
export const SILENT_SECONDS = 20;
