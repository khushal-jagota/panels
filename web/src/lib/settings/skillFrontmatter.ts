/**
 * Some stored skill bodies begin with a copy of their frontmatter, so saving must write
 * frontmatter plus body back unchanged.
 */
export function splitSkillFrontmatter(markdown: string): { frontmatter: string; body: string } {
  let offset = skipBlankLines(markdown, 0);
  for (let next = blockEnd(markdown, offset); next !== null; next = blockEnd(markdown, offset)) {
    offset = skipBlankLines(markdown, next);
  }
  return { frontmatter: markdown.slice(0, offset), body: markdown.slice(offset) };
}

function lineAt(text: string, start: number): { line: string; next: number } {
  const newline = text.indexOf("\n", start);
  const stop = newline < 0 ? text.length : newline;
  return { line: text.slice(start, stop).replace(/\r$/, ""), next: newline < 0 ? text.length : newline + 1 };
}

function skipBlankLines(text: string, start: number): number {
  let cursor = start;
  while (cursor < text.length) {
    const { line, next } = lineAt(text, cursor);
    if (line.trim() !== "" || next === cursor) break;
    cursor = next;
  }
  return cursor;
}

function blockEnd(text: string, start: number): number | null {
  if (start >= text.length) return null;
  const open = lineAt(text, start);
  if (open.line.trim() !== "---") return null;
  let cursor = open.next;
  let keyed = false;
  while (cursor < text.length) {
    const { line, next } = lineAt(text, cursor);
    if (line.trim() === "---") return keyed ? next : null;
    if (!keyed && line.trim() !== "") {
      if (!/^[A-Za-z_][\w-]*[ \t]*:/.test(line)) return null;
      keyed = true;
    }
    cursor = next;
  }
  return null;
}
