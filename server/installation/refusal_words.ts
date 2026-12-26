/** Home control changed nothing, and its message says why. */
export class HomeRefusal extends Error {}

/** The start of a failed command's message in server/environments/release/process.ts. */
const FAILED_COMMAND = 'release command failed: ';

/** A combined failure names its causes, so the refusal says what went wrong. */
export function refusal_words(error: unknown): string {
  const words = every_message(error);
  if (/ENOSPC|no space left on device|database or disk is full/i.test(words))
    return 'This computer does not have enough free disk space. Free some space, then try again.';
  return words.includes(FAILED_COMMAND)
    ? `A step of the setup did not work. Try again. (${words.replaceAll(FAILED_COMMAND, '').trim()})`
    : words;
}
function every_message(error: unknown): string {
  if (error instanceof AggregateError)
    return `${error.message} (${error.errors.map(every_message).join('; ')})`;
  return error instanceof Error ? error.message : String(error);
}
