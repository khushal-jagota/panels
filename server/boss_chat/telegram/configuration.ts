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
/** The last text of a card leaves this much for the result. */
export const LONGEST_RESULT = 1500;
/** A bot can load no larger file, and it can send no larger file or picture. */
export const LARGEST_FILE_IN = 20 * 1024 * 1024;
export const LARGEST_FILE_OUT = 50 * 1024 * 1024;
export const LARGEST_PICTURE_OUT = 10 * 1024 * 1024;
/** The files of one album can come in two answers of Telegram. */
export const ALBUM_MS = 1000;
/** The longest text on a notice that Telegram shows over the chat. */
export const LONGEST_NOTICE = 200;
/** Forms that the User left. Without an end, the saved text only grows. */
export const MOST_OPEN_FORMS = 20;
export const MOST_FORM_MESSAGES = 1000;
