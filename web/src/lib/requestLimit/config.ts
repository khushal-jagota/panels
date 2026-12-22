/** How long one request waits for the server, shared by the fetch boundary and tests. */
export const REQUEST_LIMIT_MS = 25_000;
/** A message send: a cold backend starts, or a running turn confirms that it stopped. */
export const SEND_REQUEST_LIMIT_MS = 30_000;
/** Give the socket this long to acknowledge an identified text send before HTTP takes over. */
export const SEND_SOCKET_WAIT_MS = 750;
/**
 * The wait for the model list. The same read brings each agent's version and identity.
 * The server answers within 20 s.
 */
export const BACKEND_READ_LIMIT_MS = 25_000;
/**
 * Checks or cancels an update that waits for Workers. A cancel makes two calls to the machine, and
 * the server allows 60 s for each. The app stops its wait at 100 s, before both can end.
 */
export const QUEUED_BACKEND_UPDATE_LIMIT_MS = 100_000;
/** The server runs the CLI update inside the request and allows it 600 s. */
export const BACKEND_UPDATE_LIMIT_MS = 660_000;
/** The server allows two 20 s probes and a 60 s exchange for a sign-in step. */
export const BACKEND_SIGN_IN_LIMIT_MS = 120_000;
/** A usage window scans the recorded transcripts, and the server sets no limit for it. */
export const USAGE_SCAN_LIMIT_MS = 120_000;
/** The wait for a voice note to become text, its upload included. The server answers within 20 s. */
export const VOICE_TRANSCRIPTION_LIMIT_MS = 25_000;
/** The server waits up to 30 s for the Ticket's machine before it answers. */
export const WORKER_CLEANUP_RECHECK_LIMIT_MS = 60_000;
/** Archive and delete stop a Manager. Delete can also stop each of its Workers in turn. */
export const MANAGER_RETIREMENT_LIMIT_MS = 300_000;
/**
 * A work move stops the source conversation, waits up to 60 s for the source machine
 * to prove that the work stopped, and starts a conversation on the destination.
 */
export const WORK_MOVE_LIMIT_MS = 120_000;
/** Move everything moves one owner after another, and the server sets no limit for it. */
export const WORK_MOVE_EVERYTHING_LIMIT_MS = 600_000;
/** A document in the file viewer. Its place says after 30 s that no answer came (fileWait.ts), and
 *  the read goes on, so a slow one still appears. */
export const FILE_READ_LIMIT_MS = 120_000;
/** The server copies a kept file of up to 250 MiB, to send it again. */
export const ATTACHMENT_COPY_LIMIT_MS = 120_000;
/** How long a control that closes on save waits for its screen to show the saved value. */
export const SCREEN_REFRESH_WAIT_MS = 2_000;
