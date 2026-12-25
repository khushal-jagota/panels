/** A combined failure names its causes, so the refusal says what went wrong. */
export function refusal_words(error: unknown): string {
  const words = every_message(error);
  return /ENOSPC|no space left on device|database or disk is full/i.test(words)
    ? 'This computer does not have enough free disk space. Free some space, then try again.'
    : words;
}
function every_message(error: unknown): string {
  if (error instanceof AggregateError)
    return `${error.message} (${error.errors.map(every_message).join('; ')})`;
  return error instanceof Error ? error.message : String(error);
}
