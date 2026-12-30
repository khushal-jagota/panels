import { constants } from 'node:buffer';

export const skill_storage_message =
  'This skill is too large to save. This computer can store about ' +
  Math.round((constants.MAX_STRING_LENGTH * 3) / 4 / 1024 / 1024) +
  ' MiB of skill files.';

// Supporting files are base64 strings in one JSON value. Account for the exact padding.
export function encoded_length(bytes: number) {
  return 4 * Math.ceil(bytes / 3);
}
export function fits_storage(characters: number) {
  return characters <= constants.MAX_STRING_LENGTH;
}
export function string_too_long(error: unknown) {
  return (
    (error as NodeJS.ErrnoException)?.code === 'ERR_STRING_TOO_LONG' ||
    (error instanceof RangeError && error.message === 'Invalid string length')
  );
}
