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
/** Electron cannot report upload progress. Allow 50,000 bytes/s, then 20 s to transcribe and 5 s to reply. */
export function voiceTranscriptionLimitMs(bytes: number): number {
  return 25_000 + Math.ceil(bytes * 1000 / 50_000);
}
/** The server waits up to 30 s for the Ticket's machine before it answers. */
export const WORKER_CLEANUP_RECHECK_LIMIT_MS = 60_000;
/** The home wakes the cloud computer of the task, to say what only it has. */
export const TICKET_DELETION_READ_LIMIT_MS = 100_000;
/** A document in the file viewer. Its place says after 30 s that no answer came (fileWait.ts), and
 *  the read goes on, so a slow one still appears. */
export const FILE_READ_LIMIT_MS = 120_000;
/** The server copies a kept file of up to 250 MiB, to send it again. */
export const ATTACHMENT_COPY_LIMIT_MS = 120_000;
export const SCREEN_REFRESH_WAIT_MS = 2_000;
