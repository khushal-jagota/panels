/** The commands in a text, as words. A quote holds one word, and `;`, `|`, `&`, `(`, `)` and "`" end a command. */
function commands(text: string): string[][] {
  const found: string[][] = [[]];
  const parts = /((?:\\[^]|'[^']*'|"(?:\\[^]|[^"\\])*"|[^\s;&|()`'"\\])+)|([;&|()`\n])|[^]/g;
  for (const [, word, end] of text.replace(/\\\r?\n/g, ' ').matchAll(parts)) {
    if (end) found.push([]);
    if (word)
      found
        .at(-1)!
        .push(
          word.replace(
            /'([^']*)'|"((?:\\[^]|[^"\\])*)"|\\([^])/g,
            (_all, plain?: string, quoted?: string, one?: string) =>
              plain ?? quoted?.replace(/\\(["\\$`])/g, '$1') ?? one!,
          ),
        );
  }
  return found;
}
/** The words of a command after its options. An option can have a value. */
const after_options = (words: string[], name: RegExp): string[] | null => {
  let at = 0;
  while (words[at]?.startsWith('-')) at += name.test(words[at + 1] ?? '-') ? 1 : 2;
  return name.test(words[at] ?? '') ? words.slice(at + 1) : null;
};
/** `panels preview prepare` or `register`, also with a full path, in another command or as a list. */
function opens_a_preview(text: string, depth = 0): boolean {
  if (depth > 5) return false;
  const list = words_of_list(text);
  return (list ? [list] : commands(text)).some(
    (words) =>
      words.some((word, at) => {
        if (!/(?:^|[/=])(?:panels|staff)$/.test(word)) return false;
        const rest = after_options(words.slice(at + 1), /^preview$/);
        return !!rest && !!after_options(rest, /^(?:prepare|register)$/);
      }) || words.some((word) => /[\s`]/.test(word) && opens_a_preview(word, depth + 1)),
  );
}
function words_of_list(text: string): string[] | null {
  if (!text.trim().startsWith('[')) return null;
  try {
    return (JSON.parse(text) as unknown[]).map(String);
  } catch {
    return null;
  }
}

/** What Regular Staff adds to a command that waits for a yes. It is not the agent's reason. */
export const command_note = (command: string | null | undefined): string | null =>
  command && opens_a_preview(command)
    ? 'If you allow this, the preview opens with your login and can act as you.'
    : null;
