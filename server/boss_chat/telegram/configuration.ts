import type { HomeKeyName } from '../../connections/keys/index.ts';

export const TELEGRAM_KEY: HomeKeyName = 'The Boss in Telegram';
export const TELEGRAM_ADDRESS = 'https://api.telegram.org/';
export const CODE_SECONDS = 15 * 60;
/** Settings says that the line is down only after this time, because short breaks are normal. */
export const DOWN_SECONDS = 60;
export const FIRST_WAIT_MS = 1000;
export const LONGEST_WAIT_MS = 30_000;
export const ANSWER_MS = 30_000;
/** Telegram holds a request for new messages open for this time. */
export const POLL_SECONDS = 25;
/** The limits of Telegram for one formatted text and for one plain text. */
export const LONGEST_FORMATTED_TEXT = 32_768;
export const LONGEST_PLAIN_TEXT = 4096;
