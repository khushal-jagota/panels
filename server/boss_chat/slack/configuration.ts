import type { HomeKeyName } from '../../connections/keys/index.ts';

export const SLACK_KEY: HomeKeyName = 'The Boss in Slack';
export const SLACK_ADDRESS = 'https://slack.com/api/';
export const CODE_SECONDS = 15 * 60;
/** Settings says that the line is down only after this time, because short breaks are normal. */
export const DOWN_SECONDS = 60;
export const FIRST_WAIT_MS = 1000;
export const LONGEST_WAIT_MS = 30_000;
export const ANSWER_MS = 30_000;
export const PING_MS = 15_000;
/** The limit of Slack for one text in Markdown. */
export const LONGEST_TEXT = 12_000;
/** The last text of a card leaves this much for the result. */
export const LONGEST_RESULT = 1500;
export const HISTORY_PAGE = 200;
