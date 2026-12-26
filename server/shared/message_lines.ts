const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;

/**
 * Take each line that `claim` answers for out of a message, in the order written. A line in a code
 * block or with an indent belongs to the words around it, so `claim` never sees it.
 */
export function split_message_lines<Part extends object>(
  text: string,
  claim: (line: string, is_last: boolean) => Part | null,
): (string | Part)[] {
  const result: (string | Part)[] = [];
  let words: string[] = [];
  const end_words = () => {
    const joined = words.join('\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
    if (joined.trim()) result.push(joined);
    words = [];
  };
  let fence: string | null = null;
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    if (fence !== null) {
      const closing: string = line.trim();
      if (closing.startsWith(fence) && !closing.replaceAll(fence[0]!, '')) fence = null;
      words.push(line);
      continue;
    }
    fence = FENCE.exec(line)?.[1] ?? null;
    const part =
      fence === null && /^\S/.test(line) ? claim(line.trimEnd(), index === lines.length - 1) : null;
    if (part === null) {
      words.push(line);
      continue;
    }
    end_words();
    result.push(part);
  }
  end_words();
  return result;
}

/** `![alt](address)` or `[label](address)` as the whole line. A file name in it can hold brackets. */
export function line_reference(
  line: string,
): { image: boolean; label: string; address: string } | null {
  const start = /^(!?)\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\(/.exec(line);
  if (!start || !line.endsWith(')')) return null;
  const inside = without_title(line.slice(start[0].length, -1).trim());
  const address = /^<([^<>]*)>$/.exec(inside)?.[1] ?? inside;
  return address && closes_every_bracket(address)
    ? { image: start[1] === '!', label: start[2]!, address }
    : null;
}
/** One expression for the address and its title takes minutes on a long line. */
function without_title(inside: string): string {
  if (!inside.endsWith('"')) return inside;
  const words = inside.slice(0, Math.max(0, inside.lastIndexOf('"', inside.length - 2)));
  return /\s$/.test(words.slice(-1)) ? words.trimEnd() : inside;
}

/** False for the text between two links on one line, such as `a) and [b](c`. */
function closes_every_bracket(address: string): boolean {
  let open = 0;
  for (const character of address) {
    if (character === '(') open += 1;
    if (character === ')' && --open < 0) return false;
  }
  return open === 0;
}
