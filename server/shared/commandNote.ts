/** `panels preview prepare` or `register`, also with a full path, with quotes and with options between. */
const OPTIONS = String.raw`(?:-[^\s;&|]+\s+(?:(?!preview\b)[^-\s;&|][^\s;&|]*\s+)?)*`;
const OPENS_A_PREVIEW = new RegExp(
  String.raw`(?:^|[\s/;&|(])panels\s+${OPTIONS}preview\s+${OPTIONS}(?:prepare|register)(?![\w-])`,
);

/** What Regular Staff adds to a command that waits for a yes. It is not the agent's reason. */
export function command_note(command: string | null | undefined): string | null {
  if (!command) return null;
  const plain = command.replace(/\\\r?\n/g, ' ').replace(/["'\\]/g, '');
  return OPENS_A_PREVIEW.test(plain)
    ? 'If you allow this, the preview opens with your login and can act as you.'
    : null;
}
