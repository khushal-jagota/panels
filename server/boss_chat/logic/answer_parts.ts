/** The texts to post for one Markdown text of the home, in order. */
export function answer_parts(
  markdown: string,
  home_address: string | null,
  longest: number,
): string[] {
  // A permission can contain a link or chart as literal input. Keep each piece of it in code.
  const parts: string[] = [];
  const add = (part: string) => {
    const last = parts.at(-1);
    if (last && last.length + part.length <= longest) parts[parts.length - 1] += part;
    else if (part) parts.push(part);
  };
  let start = 0;
  for (const match of markdown.matchAll(/^(`{3,})\n([\s\S]*?)^\1$/gm)) {
    const [whole, fence, body] = match;
    const room = longest - 2 * fence.length - 2;
    if (room < 2) continue;
    for (const part of prose(markdown.slice(start, match.index), home_address, longest)) add(part);
    if (whole.length <= longest) add(whole);
    else
      for (const part of cut(body, room))
        add(fence + '\n' + part + (part.endsWith('\n') ? '' : '\n') + fence);
    start = match.index + whole.length;
  }
  for (const part of prose(markdown.slice(start), home_address, longest)) add(part);
  return parts;
}
function prose(markdown: string, home_address: string | null, longest: number): string[] {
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
