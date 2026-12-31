export const MAX_NAME_LENGTH = 200;
export const MAX_LIST_LIMIT = 100;
export const MAX_FIELDS = 20;
export const MAX_FIELD_VALUE_LENGTH = 16384;
export const FIELD_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
/** Only the home reads these, so no script and no agent gets their values. */
export const HOME_KEY_NAMES = [
  'The Boss in Slack',
  'The Boss in Telegram',
  'Voice transcription',
] as const;
