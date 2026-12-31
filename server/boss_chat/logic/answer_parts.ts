/** The texts to post for one Markdown text of the home, in order. */
export function answer_parts(
  markdown: string,
  home_address: string | null,
  longest: number,
): string[] {
  const text = markdown
    .replace(
      /^(`{3,}|~{3,})(?:regular-staff|panels)-chart[ \t]*\r?\n[\s\S]*?^\1[ \t]*$/gm,
      () => 'There is a chart in Regular Staff.',
    )
    .replace(/(?<!!)\[([^\]\n]*)\]\((\/[^)\s]*)\)/g, (_, label: string, path: string) =>
      home_address === null ? label : `[${label}](${home_address}${path})`,
    );
  return cut(text, longest);
}
export function cut(text: string, longest: number): string[] {
  let rest = text;
  const parts: string[] = [];
  while (rest.length > longest) {
    const at = cut_at(rest.slice(0, longest));
    parts.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  return [...parts, rest];
}
/** After a paragraph if possible, else after a line, and never inside one character. */
function cut_at(text: string): number {
  for (const end of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(end);
    if (at > 0) return at + end.length;
  }
  return /[\uD800-\uDBFF]$/.test(text) ? text.length - 1 : text.length;
}
